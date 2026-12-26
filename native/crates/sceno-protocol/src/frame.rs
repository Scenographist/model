//! Frames: a 64-byte header, one canonical JSON document, and dense buffers.

use crate::control::{ALIGN, Control, Kind, check_buffers, check_control, padded, read_control};
use crate::hash::{hex, hmac_sha256, same, sha256};
use crate::{
    BufferInfo, Dtype, Error, KEY_BYTES, MAX_BUFFERS, MAX_CONTROL_BYTES, MAX_PAYLOAD_BYTES, Result, json, layout,
};
use std::io::{ErrorKind, Read, Write};

pub const HEADER_BYTES: usize = 64;
const MAGIC: &[u8; 4] = b"SNC1";

/// A dense array, row-major and little-endian. The bytes need not be aligned:
/// read items with `from_le_bytes`, as the functions here do.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tensor {
    pub name: String,
    pub dtype: Dtype,
    pub shape: Vec<u64>,
    pub data: Vec<u8>,
}
macro_rules! items {
    ($read:ident, $write:ident, $t:ty, $dtype:ident) => {
        /// The items, copied out. `None` when the tensor holds another type.
        pub fn $read(&self) -> Option<Vec<$t>> {
            let (items, rest) = self.data.as_chunks::<{ size_of::<$t>() }>();
            (self.dtype == Dtype::$dtype && rest.is_empty())
                .then(|| items.iter().map(|b| <$t>::from_le_bytes(*b)).collect())
        }
        pub fn $write(name: &str, shape: &[u64], items: &[$t]) -> Tensor {
            let data = items.iter().flat_map(|x| x.to_le_bytes()).collect();
            Tensor { name: name.to_owned(), dtype: Dtype::$dtype, shape: shape.to_vec(), data }
        }
    };
}
impl Tensor {
    items!(to_f64, from_f64, f64, F64);
    items!(to_f32, from_f32, f32, F32);
    items!(to_u32, from_u32, u32, U32);
    items!(to_u64, from_u64, u64, U64);
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub control: Control,
    pub control_sha256: String,
    pub tensors: Vec<Tensor>,
}

/// The descriptors of these tensors, in this order.
pub fn describe(tensors: &[Tensor]) -> Result<Vec<BufferInfo>> {
    let mut offset = 0;
    tensors
        .iter()
        .map(|t| {
            let size = t.data.len() as u64;
            let (strides, _) = layout(t.dtype, &t.shape)
                .filter(|fit| fit.1 == size)
                .ok_or_else(|| Error::new("BUFFER_MISMATCH", format!("{}: the shape does not fit the data", t.name)))?;
            let info = BufferInfo {
                name: t.name.clone(),
                dtype: t.dtype,
                shape: t.shape.clone(),
                strides,
                offset,
                byte_length: size,
                sha256: hex(&sha256(&[&t.data])),
            };
            offset += padded(size);
            Ok(info)
        })
        .collect()
}

fn output(e: std::io::Error) -> Error {
    Error::new("CHANNEL_CLOSED", format!("the output cannot be written: {}", e.kind()))
}

#[derive(Debug)]
pub struct FrameWriter<W> {
    to: W,
    key: [u8; KEY_BYTES],
    sequence: u64,
}
impl<W: Write> FrameWriter<W> {
    pub fn new(to: W, key: [u8; KEY_BYTES]) -> Self {
        FrameWriter { to, key, sequence: 0 }
    }
    /// Nothing is written when the document or its buffers are not allowed.
    pub fn write(&mut self, control: &Control, tensors: &[Tensor]) -> Result<()> {
        let value = control.to_json()?;
        check_control(control.kind(), &value)?;
        let infos = control.buffers();
        if infos.len() != tensors.len() {
            return Err(Error::new("BUFFER_MISMATCH", "the document describes another number of buffers"));
        }
        let payload = tensors.iter().map(|t| padded(t.data.len() as u64)).sum::<u64>();
        check_buffers(infos, payload)?;
        let text = json::canonical(&value)?;
        if text.len() > MAX_CONTROL_BYTES || payload > MAX_PAYLOAD_BYTES {
            return Err(Error::new("FRAME_TOO_LARGE", "the frame is over the limit"));
        }
        let mut head = [0u8; HEADER_BYTES];
        head[..4].copy_from_slice(MAGIC);
        head[4] = control.kind() as u8;
        head[6..8].copy_from_slice(&1u16.to_le_bytes());
        head[8..12].copy_from_slice(&(text.len() as u32).to_le_bytes());
        head[12..16].copy_from_slice(&(tensors.len() as u32).to_le_bytes());
        head[16..24].copy_from_slice(&payload.to_le_bytes());
        head[24..32].copy_from_slice(&(self.sequence + 1).to_le_bytes());
        let mac = hmac_sha256(&self.key, &[&head[..32], text.as_bytes()]);
        head[32..].copy_from_slice(&mac);
        self.sequence += 1;
        self.to.write_all(&head).map_err(output)?;
        self.aligned(text.as_bytes())?;
        tensors.iter().try_for_each(|t| self.aligned(&t.data))?;
        self.to.flush().map_err(output)
    }
    fn aligned(&mut self, bytes: &[u8]) -> Result<()> {
        let gap = bytes.len().next_multiple_of(ALIGN as usize) - bytes.len();
        self.to.write_all(bytes).and_then(|()| self.to.write_all(&[0; ALIGN as usize][..gap])).map_err(output)
    }
}

/// Reads whole, checked frames. After an error the channel is finished.
#[derive(Debug)]
pub struct FrameReader<R> {
    from: R,
    key: [u8; KEY_BYTES],
    max_payload: u64,
    sequence: u64,
}
impl<R: Read> FrameReader<R> {
    pub fn new(from: R, key: [u8; KEY_BYTES], max_payload_bytes: u64) -> Self {
        FrameReader { from, key, max_payload: max_payload_bytes, sequence: 0 }
    }
    fn fill(&mut self, to: &mut [u8]) -> Result<usize> {
        let mut n = 0;
        while n < to.len() {
            match self.from.read(&mut to[n..]) {
                Ok(0) => break,
                Ok(k) => n += k,
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(_) => break,
            }
        }
        Ok(n)
    }
    /// The size was checked against a limit before this asks for memory.
    fn block(&mut self, size: u64) -> Result<Vec<u8>> {
        let size = usize::try_from(size).map_err(|_| Error::new("FRAME_TOO_LARGE", "the frame is over the limit"))?;
        let mut block = Vec::new();
        block.try_reserve_exact(size).map_err(|_| Error::new("FRAME_TOO_LARGE", "the system gave no memory"))?;
        block.resize(size, 0);
        if self.fill(&mut block)? != size {
            return Err(Error::new("TRUNCATED_FRAME", "the input ended inside a frame"));
        }
        Ok(block)
    }
    /// The next frame, or `None` at the end of the input.
    pub fn read(&mut self) -> Result<Option<Frame>> {
        let mut head = [0u8; HEADER_BYTES];
        match self.fill(&mut head)? {
            0 => return Ok(None),
            HEADER_BYTES => {}
            _ => return Err(Error::new("TRUNCATED_FRAME", "the input ended inside a frame")),
        }
        let number = |from: usize, to: usize| head[from..to].iter().rev().fold(0u64, |n, b| n << 8 | u64::from(*b));
        let (size, count, payload, sequence) = (number(8, 12), number(12, 16), number(16, 24), number(24, 32));
        if &head[..4] != MAGIC {
            return Err(Error::new("BAD_MAGIC", "not a frame of this protocol"));
        }
        if number(6, 8) != 1 {
            return Err(Error::new("UNSUPPORTED_VERSION", "only version 1 is known"));
        }
        let kind = Kind::ALL.into_iter().find(|k| *k as u8 == head[4]);
        let (Some(kind), 0, 1.., 0) = (kind, head[5], size, payload % ALIGN) else {
            return Err(Error::new("BAD_FRAME", "the header contradicts itself"));
        };
        if size > MAX_CONTROL_BYTES as u64 || count > MAX_BUFFERS as u64 || payload > self.max_payload {
            return Err(Error::new("FRAME_TOO_LARGE", "the frame is over the limit"));
        }
        let block = self.block(padded(size))?;
        let (text, gap) = block.split_at(size as usize);
        if !same(&hmac_sha256(&self.key, &[&head[..32], text]), &head[32..]) {
            return Err(Error::new("MAC_MISMATCH", "the frame was not made with this key"));
        }
        if sequence != self.sequence + 1 {
            return Err(Error::new("SEQUENCE_MISMATCH", "a frame was repeated, lost or moved"));
        }
        let padding = |gap: &[u8]| match gap.iter().all(|b| *b == 0) {
            true => Ok(()),
            false => Err(Error::new("BAD_FRAME", "the padding is not zero")),
        };
        padding(gap)?;
        let control = read_control(kind, text)?;
        if control.buffers().len() as u64 != count {
            return Err(Error::new("BUFFER_MISMATCH", "the header counts another number of buffers"));
        }
        check_buffers(control.buffers(), payload)?;
        self.sequence += 1;
        let mut tensors = Vec::with_capacity(control.buffers().len());
        for b in control.buffers() {
            // Each buffer gets its own memory, so that it can be moved to a kernel without another copy.
            let mut data = self.block(padded(b.byte_length))?;
            padding(&data[b.byte_length as usize..])?;
            data.truncate(b.byte_length as usize);
            if hex(&sha256(&[&data])) != b.sha256 {
                return Err(Error::new("BUFFER_DIGEST_MISMATCH", format!("{} is not what was described", b.name)));
            }
            tensors.push(Tensor { name: b.name.clone(), dtype: b.dtype, shape: b.shape.clone(), data });
        }
        Ok(Some(Frame { control_sha256: hex(&sha256(&[text])), control, tensors }))
    }
}
