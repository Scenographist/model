// Texts as buffers of the internal channel.
import { type Tensor, tensor } from '../native/frame.ts';

export const textTensor = (name: string, text: string): Tensor => { const data = new TextEncoder().encode(text); return tensor(name, 'u8', [data.length], data); };
