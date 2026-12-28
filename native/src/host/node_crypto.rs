/// `node:crypto`: hashes and HMACs (`createHash`, `createHmac`, `hash`), `randomBytes`,
/// `randomUUID` and `timingSafeEqual`, embedded in generated code that uses them (see
/// docs/language/host-apis.md).
///
/// Digests come from the RustCrypto crates (byte-exact: they are defined by their input), random
/// bytes from the operating system (`getrandom`), or on `wasm32` the JavaScript host's
/// `crypto.getRandomValues`. A hash is an object with identity: `update`
/// returns the same object, and after `digest` it throws Node.js's `Digest already called`.
pub mod __tsr_host_node_crypto {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use super::__tsr_host_node_buffer::{self as buffer, Buffer};
    use ::std::vec::Vec;

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    // Node formats large, integral sizes with underscores and spells nonfinite numbers and
    // exponents as JavaScript does.
    fn received(size: f64) -> ::std::string::String {
        if size.is_nan() {
            return "NaN".into();
        }
        if size.is_infinite() {
            return if size < 0.0 { "-Infinity" } else { "Infinity" }.into();
        }
        let mut text = if size.abs() >= 1e21 {
            ::std::format!("{size:e}").replace('e', "e+")
        } else if size != 0.0 && size.abs() < 1e-6 {
            ::std::format!("{size:e}")
        } else {
            size.to_string()
        };
        if size.abs() > 4_294_967_296.0 && size.fract() == 0.0 {
            let start = usize::from(text.starts_with('-'));
            let mut i = text.len();
            while i > start + 3 {
                i -= 3;
                text.insert(i, '_');
            }
        }
        text
    }

    /// `crypto.timingSafeEqual(a, b)`.
    pub fn timing_safe_equal(a: &[u8], b: &[u8]) -> Result<bool, Error> {
        if a.len() != b.len() {
            return Err(Error::new(
                "RangeError",
                units("Input buffers must have the same byte length"),
            ));
        }
        // Every byte is compared, whatever the first difference.
        Ok(a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0)
    }

    // @helper host_node_hash
    use ::std::boxed::Box;
    use ::std::sync::{Arc, Mutex, MutexGuard};

    /// A running digest (a hash or an HMAC).
    trait Digester: Send {
        fn update(&mut self, data: &[u8]);
        fn finish(self: Box<Self>) -> Vec<u8>;
        fn copy(&self) -> Box<dyn Digester>;
    }

    struct Plain<D>(D);

    impl<D: ::sha2::Digest + Clone + Send + 'static> Digester for Plain<D> {
        fn update(&mut self, data: &[u8]) {
            ::sha2::Digest::update(&mut self.0, data);
        }
        fn finish(self: Box<Self>) -> Vec<u8> {
            ::sha2::Digest::finalize(self.0).to_vec()
        }
        fn copy(&self) -> Box<dyn Digester> {
            Box::new(Plain(self.0.clone()))
        }
    }

    struct Keyed<M>(M);

    impl<M: ::hmac::Mac + Clone + Send + 'static> Digester for Keyed<M> {
        fn update(&mut self, data: &[u8]) {
            ::hmac::Mac::update(&mut self.0, data);
        }
        fn finish(self: Box<Self>) -> Vec<u8> {
            ::hmac::Mac::finalize(self.0).into_bytes().to_vec()
        }
        fn copy(&self) -> Box<dyn Digester> {
            Box::new(Keyed(self.0.clone()))
        }
    }

    /// The algorithms, by the index the front end resolves a name to.
    fn digester(algorithm: u32) -> Box<dyn Digester> {
        match algorithm {
            0 => Box::new(Plain(<::md5::Md5 as ::sha2::Digest>::new())),
            1 => Box::new(Plain(<::sha1::Sha1 as ::sha2::Digest>::new())),
            2 => Box::new(Plain(<::sha2::Sha224 as ::sha2::Digest>::new())),
            3 => Box::new(Plain(<::sha2::Sha256 as ::sha2::Digest>::new())),
            4 => Box::new(Plain(<::sha2::Sha384 as ::sha2::Digest>::new())),
            5 => Box::new(Plain(<::sha2::Sha512 as ::sha2::Digest>::new())),
            6 => Box::new(Plain(<::sha2::Sha512_224 as ::sha2::Digest>::new())),
            7 => Box::new(Plain(<::sha2::Sha512_256 as ::sha2::Digest>::new())),
            8 => Box::new(Plain(<::sha3::Sha3_224 as ::sha2::Digest>::new())),
            9 => Box::new(Plain(<::sha3::Sha3_256 as ::sha2::Digest>::new())),
            10 => Box::new(Plain(<::sha3::Sha3_384 as ::sha2::Digest>::new())),
            11 => Box::new(Plain(<::sha3::Sha3_512 as ::sha2::Digest>::new())),
            _ => Box::new(Plain(<::ripemd::Ripemd160 as ::sha2::Digest>::new())),
        }
    }

    fn keyed<M: ::hmac::Mac + ::hmac::digest::KeyInit + Clone + Send + 'static>(
        key: &[u8],
    ) -> Box<dyn Digester> {
        Box::new(Keyed(
            <M as ::hmac::digest::KeyInit>::new_from_slice(key).expect("HMAC takes any key"),
        ))
    }

    fn hmac_digester(algorithm: u32, key: &[u8]) -> Box<dyn Digester> {
        use ::hmac::Hmac;
        match algorithm {
            0 => keyed::<Hmac<::md5::Md5>>(key),
            1 => keyed::<Hmac<::sha1::Sha1>>(key),
            2 => keyed::<Hmac<::sha2::Sha224>>(key),
            3 => keyed::<Hmac<::sha2::Sha256>>(key),
            4 => keyed::<Hmac<::sha2::Sha384>>(key),
            5 => keyed::<Hmac<::sha2::Sha512>>(key),
            6 => keyed::<Hmac<::sha2::Sha512_224>>(key),
            7 => keyed::<Hmac<::sha2::Sha512_256>>(key),
            8 => keyed::<Hmac<::sha3::Sha3_224>>(key),
            9 => keyed::<Hmac<::sha3::Sha3_256>>(key),
            10 => keyed::<Hmac<::sha3::Sha3_384>>(key),
            11 => keyed::<Hmac<::sha3::Sha3_512>>(key),
            _ => keyed::<Hmac<::ripemd::Ripemd160>>(key),
        }
    }

    /// A `Hash` or `Hmac` object: its running digest until `digest` is called.
    #[derive(Clone)]
    pub struct Hash(Arc<Mutex<State>>);

    struct State {
        running: Option<Box<dyn Digester>>,
        hmac: bool,
    }

    impl ::core::fmt::Debug for Hash {
        fn fmt(&self, f: &mut ::core::fmt::Formatter<'_>) -> ::core::fmt::Result {
            f.write_str("Hash")
        }
    }

    impl PartialEq for Hash {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    impl Eq for Hash {}

    impl Hash {
        fn new(running: Box<dyn Digester>, hmac: bool) -> Self {
            Hash(Arc::new(Mutex::new(State {
                running: Some(running),
                hmac,
            })))
        }

        fn state(&self) -> MutexGuard<'_, State> {
            self.0
                .lock()
                .unwrap_or_else(::std::sync::PoisonError::into_inner)
        }
    }

    fn finalized() -> Error {
        Error::new("Error", units("Digest already called"))
    }

    /// The bytes of a string in a Buffer encoding (`utf8` for `update(text)`).
    fn text_bytes(text: &[u16], encoding: &[u16]) -> Result<Vec<u8>, Error> {
        Ok(buffer::bytes(buffer::from_text(text, encoding)?))
    }

    /// Bytes as a string in a Buffer encoding (`digest('hex')`).
    fn bytes_text(bytes: Vec<u8>, encoding: &[u16]) -> Result<Vec<u16>, Error> {
        let len = bytes.len() as f64;
        buffer::string(buffer::from_bytes(bytes), encoding, 0.0, len)
    }

    /// `crypto.createHash(algorithm)`.
    pub fn create_hash(algorithm: u32) -> Hash {
        Hash::new(digester(algorithm), false)
    }

    /// `crypto.createHmac(algorithm, key)` with a byte key.
    pub fn create_hmac(algorithm: u32, key: &[u8]) -> Hash {
        Hash::new(hmac_digester(algorithm, key), true)
    }

    /// `crypto.createHmac(algorithm, key)` with a string key (UTF-8).
    pub fn create_hmac_text(algorithm: u32, key: &[u16]) -> Hash {
        let key = ::std::string::String::from_utf16_lossy(key);
        create_hmac(algorithm, key.as_bytes())
    }

    /// `hash.update(bytes)`.
    pub fn update(hash: Hash, data: &[u8]) -> Result<Hash, Error> {
        match hash.state().running.as_mut() {
            Some(running) => running.update(data),
            None => return Err(finalized()),
        }
        Ok(hash)
    }

    /// `hash.update(text, encoding)`.
    pub fn update_text(hash: Hash, data: &[u16], encoding: &[u16]) -> Result<Hash, Error> {
        if hash.state().running.is_none() {
            return Err(finalized());
        }
        let bytes = text_bytes(data, encoding)?;
        update(hash, &bytes)
    }

    fn finish(hash: &Hash) -> Result<Vec<u8>, Error> {
        let mut state = hash.state();
        match state.running.take() {
            Some(running) => Ok(running.finish()),
            // An HMAC digests to nothing again; a hash throws.
            None if state.hmac => Ok(Vec::new()),
            None => Err(finalized()),
        }
    }

    /// `hash.digest()`.
    pub fn digest(hash: Hash) -> Result<Buffer, Error> {
        Ok(buffer::from_bytes(finish(&hash)?))
    }

    /// `hash.digest(encoding)`.
    pub fn digest_text(hash: Hash, encoding: &[u16]) -> Result<Vec<u16>, Error> {
        bytes_text(finish(&hash)?, encoding)
    }

    /// `hash.copy()`.
    pub fn copy(hash: Hash) -> Result<Hash, Error> {
        let state = hash.state();
        match state.running.as_ref() {
            Some(running) => Ok(Hash::new(running.copy(), state.hmac)),
            None => Err(finalized()),
        }
    }

    /// `crypto.hash(algorithm, bytes, 'buffer')`.
    pub fn hash_bytes(algorithm: u32, data: &[u8]) -> Buffer {
        let mut running = digester(algorithm);
        running.update(data);
        buffer::from_bytes(running.finish())
    }

    /// `crypto.hash(algorithm, bytes, encoding)`.
    pub fn hash_text(algorithm: u32, data: &[u8], encoding: &[u16]) -> Result<Vec<u16>, Error> {
        let mut running = digester(algorithm);
        running.update(data);
        bytes_text(running.finish(), encoding)
    }

    /// The UTF-8 bytes of a string (a lone surrogate is U+FFFD), as `hash` and `update` take it.
    pub fn utf8(text: &[u16]) -> Vec<u8> {
        ::std::string::String::from_utf16_lossy(text).into_bytes()
    }

    /// `crypto.pbkdf2Sync(password, salt, iterations, keylen, digest)` (RFC 2898).
    pub fn pbkdf2_sync(
        password: &[u8],
        salt: &[u8],
        iterations: f64,
        keylen: f64,
        algorithm: u32,
    ) -> Result<Buffer, Error> {
        if !iterations.is_finite()
            || iterations.fract() != 0.0
            || !(1.0..=2_147_483_647.0).contains(&iterations)
        {
            let message = ::std::format!(
                "The value of \"iterations\" is out of range. It must be >= 1 && <= 2147483647. Received {}",
                received(iterations)
            );
            return Err(Error::new("RangeError", units(&message)));
        }
        if !keylen.is_finite()
            || keylen.fract() != 0.0
            || !(0.0..=2_147_483_647.0).contains(&keylen)
        {
            let message = ::std::format!(
                "The value of \"keylen\" is out of range. It must be >= 0 && <= 2147483647. Received {}",
                received(keylen)
            );
            return Err(Error::new("RangeError", units(&message)));
        }
        let iters = iterations as u32;
        let want = keylen as usize;
        if want == 0 {
            return Err(Error::new("Error", units("Deriving bits failed")));
        }
        let base = hmac_digester(algorithm, password);
        let mut out = Vec::with_capacity(want);
        let mut block: u32 = 1;
        while out.len() < want {
            let mut mac = base.copy();
            mac.update(salt);
            mac.update(&block.to_be_bytes());
            let mut u = mac.finish();
            let mut t = u.clone();
            for _ in 1..iters {
                let mut mac = base.copy();
                mac.update(&u);
                u = mac.finish();
                for (ti, ui) in t.iter_mut().zip(&u) {
                    *ti ^= *ui;
                }
            }
            out.extend_from_slice(&t);
            block += 1;
        }
        out.truncate(want);
        Ok(buffer::from_bytes(out))
    }

    /// `crypto.hkdfSync(digest, ikm, salt, info, keylen)` (RFC 5869).
    pub fn hkdf_sync(
        algorithm: u32,
        ikm: &[u8],
        salt: &[u8],
        info: &[u8],
        keylen: f64,
    ) -> Result<Vec<u8>, Error> {
        if !keylen.is_finite()
            || keylen.fract() != 0.0
            || !(0.0..=9_007_199_254_740_991.0).contains(&keylen)
        {
            let message = ::std::format!(
                "The value of \"length\" is out of range. It must be >= 0 && <= 9007199254740991. Received {}",
                received(keylen)
            );
            return Err(Error::new("RangeError", units(&message)));
        }
        let hash_len = digester(algorithm).finish().len();
        let max_len = 255 * hash_len;
        if keylen > max_len as f64 {
            return Err(Error::new("RangeError", units("Invalid key length")));
        }
        let want = keylen as usize;
        if want == 0 {
            return Err(Error::new("Error", units("Deriving bits failed")));
        }
        let actual_salt = if salt.is_empty() {
            ::std::vec![0u8; hash_len]
        } else {
            salt.to_vec()
        };
        let mut extract = hmac_digester(algorithm, &actual_salt);
        extract.update(ikm);
        let prk = extract.finish();
        let base = hmac_digester(algorithm, &prk);
        let mut out = Vec::with_capacity(want);
        let mut prev: Vec<u8> = Vec::new();
        let mut counter: u8 = 1;
        while out.len() < want {
            let mut mac = base.copy();
            mac.update(&prev);
            mac.update(info);
            mac.update(&[counter]);
            prev = mac.finish();
            out.extend_from_slice(&prev);
            counter = counter.wrapping_add(1);
        }
        out.truncate(want);
        Ok(out)
    }
    // @end-helper

    // @helper host_node_random
    /// Random bytes from the operating system, or on `wasm32` from the JavaScript host's
    /// `crypto.getRandomValues` (Node.js's, a browser's or a worker's).
    fn fill_random(bytes: &mut [u8]) {
        #[cfg(not(target_arch = "wasm32"))]
        ::getrandom::fill(bytes).expect("the operating system's random source");
        #[cfg(target_arch = "wasm32")]
        node_random_host::fill(bytes);
    }

    #[cfg(target_arch = "wasm32")]
    mod node_random_host {
        use ::wasm_bindgen::prelude::*;

        #[wasm_bindgen]
        unsafe extern "C" {
            #[wasm_bindgen(js_namespace = crypto, js_name = getRandomValues)]
            fn __tsr_get_random_values(bytes: &mut [u8]);
        }

        /// `crypto.getRandomValues` fills at most 65536 bytes a call.
        pub(super) fn fill(bytes: &mut [u8]) {
            for chunk in bytes.chunks_mut(65_536) {
                __tsr_get_random_values(chunk);
            }
        }
    }

    /// `crypto.randomBytes(size)`.
    pub fn random_bytes(size: f64) -> Result<Buffer, Error> {
        if !(0.0..=2_147_483_647.0).contains(&size) {
            let message = ::std::format!(
                "The value of \"size\" is out of range. It must be >= 0 && <= 2147483647. Received {}",
                received(size)
            );
            return Err(Error::new("RangeError", units(&message)));
        }
        let mut bytes = ::std::vec![0; size as usize];
        fill_random(&mut bytes);
        Ok(buffer::from_bytes(bytes))
    }

    /// `crypto.randomInt(min, max)`.
    pub fn random_int(min: f64, max: f64) -> Result<f64, Error> {
        fn is_safe_int(n: f64) -> bool {
            n.is_finite() && n.fract() == 0.0 && (-9_007_199_254_740_991.0..=9_007_199_254_740_991.0).contains(&n)
        }
        if !is_safe_int(min) {
            let message = ::std::format!(
                "The \"min\" argument must be a safe integer. Received type number ({})",
                received(min)
            );
            return Err(Error::new("TypeError", units(&message)));
        }
        if !is_safe_int(max) {
            let message = ::std::format!(
                "The \"max\" argument must be a safe integer. Received type number ({})",
                received(max)
            );
            return Err(Error::new("TypeError", units(&message)));
        }
        if max <= min {
            let message = ::std::format!(
                "The value of \"max\" is out of range. It must be greater than the value of \"min\" ({}). Received {}",
                received(min),
                received(max)
            );
            return Err(Error::new("RangeError", units(&message)));
        }
        let min_i = min as i64;
        let max_i = max as i64;
        let range = (max_i - min_i) as u64;
        const MAX_RANGE: u64 = 281_474_976_710_655;
        if range > MAX_RANGE {
            let message = ::std::format!(
                "The value of \"max - min\" is out of range. It must be <= 281474976710655. Received {}",
                received(range as f64)
            );
            return Err(Error::new("RangeError", units(&message)));
        }
        if range == 1 {
            return Ok(min);
        }
        let total = 1u64 << 48;
        let limit = total - (total % range);
        let mut buf = [0u8; 6];
        loop {
            fill_random(&mut buf);
            let value = (u64::from(buf[0]) << 40)
                | (u64::from(buf[1]) << 32)
                | (u64::from(buf[2]) << 24)
                | (u64::from(buf[3]) << 16)
                | (u64::from(buf[4]) << 8)
                | u64::from(buf[5]);
            if value < limit {
                return Ok((min_i + (value % range) as i64) as f64);
            }
        }
    }

    /// `crypto.randomFillSync(buffer, offset?, size?)`.
    pub fn random_fill_sync(
        buffer: Buffer,
        offset: f64,
        size: Option<f64>,
    ) -> Result<Buffer, Error> {
        let len = buffer::with_bytes_mut(&buffer, |bytes| bytes.len());
        if !offset.is_finite() || offset.fract() != 0.0 || offset < 0.0 || offset > len as f64 {
            let message = ::std::format!(
                "The value of \"offset\" is out of range. It must be >= 0 && <= {}. Received {}",
                len,
                received(offset)
            );
            return Err(Error::new("RangeError", units(&message)));
        }
        let offset_u = offset as usize;
        let size_u = match size {
            Some(s) => {
                if !s.is_finite() || s.fract() != 0.0 || !(0.0..=2_147_483_647.0).contains(&s) {
                    let message = ::std::format!(
                        "The value of \"size\" is out of range. It must be >= 0 && <= 2147483647. Received {}",
                        received(s)
                    );
                    return Err(Error::new("RangeError", units(&message)));
                }
                let s_u = s as usize;
                if s_u + offset_u > len {
                    let message = ::std::format!(
                        "The value of \"size + offset\" is out of range. It must be <= {}. Received {}",
                        len,
                        received(s + offset)
                    );
                    return Err(Error::new("RangeError", units(&message)));
                }
                s_u
            }
            None => len - offset_u,
        };
        buffer::with_bytes_mut(&buffer, |bytes| {
            fill_random(&mut bytes[offset_u..offset_u + size_u]);
        });
        Ok(buffer)
    }

    /// `crypto.randomUUID()`: a version 4 UUID.
    pub fn random_uuid() -> Vec<u16> {
        let mut bytes = [0u8; 16];
        fill_random(&mut bytes);
        bytes[6] = (bytes[6] & 0x0F) | 0x40;
        bytes[8] = (bytes[8] & 0x3F) | 0x80;
        let mut out = Vec::with_capacity(36);
        for (i, byte) in bytes.iter().enumerate() {
            if matches!(i, 4 | 6 | 8 | 10) {
                out.push(u16::from(b'-'));
            }
            for nibble in [byte >> 4, byte & 15] {
                out.push(u16::from(b"0123456789abcdef"[usize::from(nibble)]));
            }
        }
        out
    }
    // @end-helper
}
