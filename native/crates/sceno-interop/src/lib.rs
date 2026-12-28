//! Exchange files from outside. One format so far: GLB, the binary form of glTF 2.0.
//!
//! Nothing here opens a file, a path or a connection. A name of another file is given back as text.
//! That this reader understands a file does not say that an application imports it: that needs a run of the application.

pub mod glb;
mod scan;
