/// `FormData`: key/value form fields with identity and multipart/form-data encoding. Std only.
pub mod __tsr_host_formdata {
    #![allow(dead_code)]

    use ::std::sync::{Arc, Mutex};
    use ::std::vec::Vec;

    const BOUNDARY: &str = "----formdata-tsr-0123456789abcdef";

    type Entry = (Vec<u16>, Vec<u16>);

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

        fn entries_guard(&self) -> ::std::sync::MutexGuard<'_, Vec<(Vec<u16>, Vec<u16>)>> {
            self.0
                .lock()
                .unwrap_or_else(::std::sync::PoisonError::into_inner)
        }

        pub fn entries_with_owner(&self) -> Vec<(Vec<u16>, Vec<u16>, Self)> {
            self.entries_guard()
                .iter()
                .map(|(k, v)| (k.clone(), v.clone(), self.clone()))
                .collect()
        }
    }

    pub fn formdata_new() -> FormData {
        FormData::new()
    }

    pub fn formdata_append(fd: FormData, name: &[u16], value: &[u16]) {
        fd.entries_guard().push((name.to_vec(), value.to_vec()));
    }

    pub fn formdata_set(fd: FormData, name: &[u16], value: &[u16]) {
        let mut entries = fd.entries_guard();
        let mut replaced = false;
        let mut i = 0;
        while i < entries.len() {
            if entries[i].0 == name {
                if !replaced {
                    entries[i].1 = value.to_vec();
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
            entries.push((name.to_vec(), value.to_vec()));
        }
    }

    pub fn formdata_delete(fd: FormData, name: &[u16]) {
        fd.entries_guard().retain(|(k, _)| k.as_slice() != name);
    }

    pub fn formdata_get(fd: FormData, name: &[u16]) -> Option<Vec<u16>> {
        fd.entries_guard()
            .iter()
            .find(|(k, _)| k.as_slice() == name)
            .map(|(_, v)| v.clone())
    }

    pub fn formdata_get_all(fd: FormData, name: &[u16]) -> Vec<Vec<u16>> {
        fd.entries_guard()
            .iter()
            .filter(|(k, _)| k.as_slice() == name)
            .map(|(_, v)| v.clone())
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
            out.extend_from_slice(b"\"\r\n\r\n");
            let value_utf8 = ::std::string::String::from_utf16_lossy(value);
            out.extend_from_slice(value_utf8.as_bytes());
            out.extend_from_slice(b"\r\n");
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
