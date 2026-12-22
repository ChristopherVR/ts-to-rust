/// Node's in-memory Blob. Keeping the part boundaries lets reads yield between chunks.
pub mod __tsr_host_blob {
    #![allow(dead_code)]

    use ::std::string::String;
    use ::std::sync::Arc;
    use ::std::vec::Vec;

    #[derive(Clone, Debug)]
    pub struct Blob(Arc<Content>);

    #[derive(Debug)]
    struct Content {
        parts: Vec<Arc<[u8]>>,
        size: usize,
        media_type: Vec<u16>,
    }

    impl PartialEq for Blob {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    fn create(parts: Vec<Arc<[u8]>>, media_type: &[u16]) -> Blob {
        let size = parts.iter().map(|part| part.len()).sum();
        let media_type = if media_type.iter().all(|unit| (32..=126).contains(unit)) {
            media_type
                .iter()
                .map(|unit| u16::from((*unit as u8).to_ascii_lowercase()))
                .collect()
        } else {
            Vec::new()
        };
        Blob(Arc::new(Content {
            parts,
            size,
            media_type,
        }))
    }

    pub fn from_bytes(bytes: Vec<u8>) -> Blob {
        create(::std::vec![bytes.into()], &[])
    }

    pub fn from_view(bytes: &[u8]) -> Blob {
        create(::std::vec![Arc::from(bytes)], &[])
    }

    pub fn raw_bytes(blob: &Blob) -> Vec<u8> {
        let mut out = Vec::with_capacity(blob.0.size);
        for part in &blob.0.parts {
            out.extend_from_slice(part);
        }
        out
    }

    /// The turns of the event loop a read of the Blob's stream takes, as undici reads a Blob
    /// body: one after its first chunk, then two for each further part (none with no parts).
    pub fn turns(blob: &Blob) -> f64 {
        (blob.0.parts.len() * 2).saturating_sub(1) as f64
    }

    pub fn raw_type(blob: &Blob) -> Vec<u16> {
        blob.0.media_type.clone()
    }

    pub fn clone_blob(blob: &Blob) -> Blob {
        create(blob.0.parts.clone(), &blob.0.media_type)
    }

    // @helper host_blob_endings
    pub fn native_endings(value: &[u16]) -> Result<bool, super::__tsr_error::Error> {
        let text = String::from_utf16_lossy(value);
        match text.as_str() {
            "native" => Ok(true),
            "transparent" => Ok(false),
            _ => {
                let message =
                    ::std::format!("The property 'options.endings' is invalid. Received '{text}'");
                Err(super::__tsr_error::Error::new(
                    "TypeError",
                    message.encode_utf16().collect(),
                ))
            }
        }
    }
    // @end-helper

    pub fn from_text(text: &[u16], native: bool) -> Blob {
        let mut text = String::from_utf16_lossy(text);
        if native {
            text = text.replace("\r\n", "\n");
            if ::std::cfg!(windows) {
                text = text.replace('\n', "\r\n");
            }
        }
        from_bytes(text.into_bytes())
    }

    pub fn build(blobs: Vec<Blob>, media_type: &[u16]) -> Blob {
        let parts = blobs
            .iter()
            .flat_map(|blob| blob.0.parts.iter().cloned())
            .collect();
        create(parts, media_type)
    }

    pub fn size(blob: Blob) -> f64 {
        blob.0.size as f64
    }

    /// The bytes of a Blob, in one piece (a host operation sending it).
    pub fn contents(blob: &Blob) -> Vec<u8> {
        blob.0
            .parts
            .iter()
            .flat_map(|part| part.iter().copied())
            .collect()
    }

    pub fn media_type(blob: Blob) -> Vec<u16> {
        blob.0.media_type.clone()
    }

    pub fn slice(blob: Blob, start: f64, end: f64, media_type: &[u16]) -> Blob {
        let size = blob.0.size;
        let position = |index: f64| {
            if !index.is_finite() {
                0
            } else if index < 0.0 {
                size.saturating_sub((-index) as usize)
            } else {
                (index as usize).min(size)
            }
        };
        let start = position(start);
        let end = position(end);
        let mut parts = Vec::new();
        let mut cursor = 0;
        for part in &blob.0.parts {
            if start >= end || cursor >= end {
                break;
            }
            let next = cursor + part.len();
            if next >= start {
                let from = start.saturating_sub(cursor);
                let to = end.min(next) - cursor;
                parts.push(Arc::from(&part[from..to]));
            }
            cursor = next;
        }
        create(parts, media_type)
    }

    // @helper host_blob_promises
    use super::__tsr_async::{Promise, queue_microtask};

    // Node resolves the first chunk after one job, then yields twice for each
    // additional chunk. The empty list is already resolved.
    fn read(blob: Blob, remaining: usize, target: Promise<Vec<u8>>) {
        if remaining == 0 {
            let data = blob
                .0
                .parts
                .iter()
                .flat_map(|part| part.iter().copied())
                .collect();
            target.resolver().resolve(data);
        } else {
            queue_microtask(move || {
                read(blob, remaining - 1, target);
                Ok(())
            });
        }
    }

    pub fn array_buffer(blob: Blob) -> Promise<Vec<u8>> {
        let target = Promise::pending();
        let jobs = (blob.0.parts.len() * 2).saturating_sub(1);
        read(blob, jobs, target.clone());
        target
    }

    pub fn bytes(blob: Blob) -> Promise<Vec<u8>> {
        array_buffer(blob).then(Ok, Err)
    }

    pub fn text(blob: Blob) -> Promise<Vec<u16>> {
        array_buffer(blob).then(
            |bytes| {
                let input = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
                Ok(String::from_utf8_lossy(input).encode_utf16().collect())
            },
            Err,
        )
    }
    // @end-helper
}
