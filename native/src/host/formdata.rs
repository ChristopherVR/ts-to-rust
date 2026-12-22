/// `FormData`: key/value form fields (strings and Blobs) with identity and multipart/form-data encoding. Std only.
pub mod __tsr_host_formdata {
    #![allow(dead_code)]

    use ::std::sync::{Arc, Mutex};
    use ::std::vec::Vec;

    const BOUNDARY: &str = "----formdata-tsr-0123456789abcdef";

    #[derive(Clone, Debug)]
    enum EntryValue {
        Text(Vec<u16>),
        Blob {
            bytes: Vec<u8>,
            content_type: Vec<u16>,
            filename: Vec<u16>,
            /// The event loop turns reading the Blob's stream takes.
            turns: f64,
        },
    }

    impl EntryValue {
        fn as_text(&self) -> Vec<u16> {
            match self {
                Self::Text(v) => v.clone(),
                Self::Blob { filename, .. } => filename.clone(),
            }
        }
    }

    type Entry = (Vec<u16>, EntryValue);

    #[derive(Clone, Debug)]
    pub struct FormData(Arc<Mutex<Vec<Entry>>>);

    impl PartialEq for FormData {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl FormData {
        pub fn new() -> Self {
            Self(Arc::new(Mutex::new(Vec::new())))
        }

        fn entries_guard(&self) -> ::std::sync::MutexGuard<'_, Vec<Entry>> {
            self.0
                .lock()
                .unwrap_or_else(::std::sync::PoisonError::into_inner)
        }

        pub fn entries_with_owner(&self) -> Vec<(Vec<u16>, Vec<u16>, Self)> {
            self.entries_guard()
                .iter()
                .map(|(k, v)| (k.clone(), v.as_text(), self.clone()))
                .collect()
        }
    }

    pub fn formdata_new() -> FormData {
        FormData::new()
    }

    pub fn formdata_append(fd: FormData, name: &[u16], value: &[u16]) {
        fd.entries_guard()
            .push((name.to_vec(), EntryValue::Text(value.to_vec())));
    }

    pub fn formdata_set(fd: FormData, name: &[u16], value: &[u16]) {
        set_entry(fd, name, EntryValue::Text(value.to_vec()));
    }

    fn set_entry(fd: FormData, name: &[u16], value: EntryValue) {
        let mut entries = fd.entries_guard();
        let mut replaced = false;
        let mut i = 0;
        while i < entries.len() {
            if entries[i].0 == name {
                if !replaced {
                    entries[i].1 = value.clone();
                    replaced = true;
                    i += 1;
                } else {
                    entries.remove(i);
                }
            } else {
                i += 1;
            }
        }
        if !replaced {
            entries.push((name.to_vec(), value));
        }
    }

    // @helper host_formdata_blob
    pub fn formdata_append_blob(
        fd: FormData,
        name: &[u16],
        blob: super::__tsr_host_blob::Blob,
        filename: &[u16],
    ) {
        let fname = if filename.is_empty() {
            "blob".encode_utf16().collect()
        } else {
            filename.to_vec()
        };
        fd.entries_guard().push((
            name.to_vec(),
            EntryValue::Blob {
                bytes: super::__tsr_host_blob::raw_bytes(&blob),
                content_type: super::__tsr_host_blob::raw_type(&blob),
                filename: fname,
                turns: super::__tsr_host_blob::turns(&blob),
            },
        ));
    }

    pub fn formdata_set_blob(
        fd: FormData,
        name: &[u16],
        blob: super::__tsr_host_blob::Blob,
        filename: &[u16],
    ) {
        let fname = if filename.is_empty() {
            "blob".encode_utf16().collect()
        } else {
            filename.to_vec()
        };
        set_entry(
            fd,
            name,
            EntryValue::Blob {
                bytes: super::__tsr_host_blob::raw_bytes(&blob),
                content_type: super::__tsr_host_blob::raw_type(&blob),
                filename: fname,
                turns: super::__tsr_host_blob::turns(&blob),
            },
        );
    }
    // @end-helper

    pub fn formdata_delete(fd: FormData, name: &[u16]) {
        fd.entries_guard().retain(|(k, _)| k.as_slice() != name);
    }

    pub fn formdata_get(fd: FormData, name: &[u16]) -> Option<Vec<u16>> {
        fd.entries_guard()
            .iter()
            .find(|(k, _)| k.as_slice() == name)
            .map(|(_, v)| v.as_text())
    }

    pub fn formdata_get_all(fd: FormData, name: &[u16]) -> Vec<Vec<u16>> {
        fd.entries_guard()
            .iter()
            .filter(|(k, _)| k.as_slice() == name)
            .map(|(_, v)| v.as_text())
            .collect()
    }

    pub fn formdata_has(fd: FormData, name: &[u16]) -> bool {
        fd.entries_guard().iter().any(|(k, _)| k.as_slice() == name)
    }

    fn escape_name(text: &str, out: &mut Vec<u8>) {
        for byte in text.as_bytes() {
            match *byte {
                b'\r' => out.extend_from_slice(b"%0D"),
                b'\n' => out.extend_from_slice(b"%0A"),
                b'"' => out.extend_from_slice(b"%22"),
                other => out.push(other),
            }
        }
    }

    /// The event loop turns reading the multipart body takes: those of its Blobs' streams.
    pub fn formdata_turns(fd: FormData) -> f64 {
        fd.entries_guard()
            .iter()
            .map(|(_, value)| match value {
                EntryValue::Blob { turns, .. } => *turns,
                EntryValue::Text(_) => 0.0,
            })
            .sum()
    }

    /// Encode entries as RFC 7578 `multipart/form-data`.
    pub fn formdata_body(fd: FormData) -> Vec<u8> {
        let entries = fd.entries_guard();
        let mut out = Vec::new();
        for (name, value) in entries.iter() {
            out.extend_from_slice(b"--");
            out.extend_from_slice(BOUNDARY.as_bytes());
            out.extend_from_slice(b"\r\nContent-Disposition: form-data; name=\"");
            let name_utf8 = ::std::string::String::from_utf16_lossy(name);
            escape_name(&name_utf8, &mut out);
            match value {
                EntryValue::Text(text) => {
                    out.extend_from_slice(b"\"\r\n\r\n");
                    let value_utf8 = ::std::string::String::from_utf16_lossy(text);
                    out.extend_from_slice(value_utf8.as_bytes());
                    out.extend_from_slice(b"\r\n");
                }
                EntryValue::Blob {
                    bytes,
                    content_type,
                    filename,
                    ..
                } => {
                    out.extend_from_slice(b"\"; filename=\"");
                    let fname_utf8 = ::std::string::String::from_utf16_lossy(filename);
                    escape_name(&fname_utf8, &mut out);
                    out.extend_from_slice(b"\"\r\nContent-Type: ");
                    let ct = if content_type.is_empty() {
                        ::std::string::String::from("application/octet-stream")
                    } else {
                        ::std::string::String::from_utf16_lossy(content_type)
                    };
                    out.extend_from_slice(ct.as_bytes());
                    out.extend_from_slice(b"\r\n\r\n");
                    out.extend_from_slice(bytes);
                    out.extend_from_slice(b"\r\n");
                }
            }
        }
        out.extend_from_slice(b"--");
        out.extend_from_slice(BOUNDARY.as_bytes());
        out.extend_from_slice(b"--\r\n");
        out
    }

    pub fn formdata_content_type(_fd: FormData) -> Option<Vec<u16>> {
        Some(
            ::std::format!("multipart/form-data; boundary={BOUNDARY}")
                .encode_utf16()
                .collect(),
        )
    }
}
