/// Web Crypto (`crypto.getRandomValues`, `crypto.randomUUID`, `crypto.subtle`), embedded in
/// generated code that uses it (see docs/language/host-apis.md).
///
/// Random bytes come from the operating system (`getrandom`), or on `wasm32` from the
/// JavaScript host's `crypto.getRandomValues`; digests, HMAC and AES-CBC from
/// the RustCrypto crates. Errors are the `DOMException`s Node.js rejects with, and promises
/// settle when Node.js's do: argument errors at once or one job later, finished operations in
/// a host task (a macrotask, as Node.js's thread pool completes them).
pub mod __tsr_host_crypto {
    #![allow(dead_code)]

    use super::__tsr_error::Error;
    use ::std::vec::Vec;

    fn dom_exception(name: &str, message: &str) -> Error {
        Error::dom_exception(name, message.encode_utf16().collect())
    }

    /// The global `crypto` object.
    #[derive(Clone, Debug, Default, PartialEq, Eq)]
    pub struct Crypto;

    /// `crypto.subtle`.
    #[derive(Clone, Debug, Default, PartialEq, Eq)]
    pub struct Subtle;

    /// `crypto.subtle` of a `crypto` object.
    pub fn subtle(_: Crypto) -> Subtle {
        Subtle
    }

    // @helper host_random
    /// An element of an integer typed array `getRandomValues` fills.
    pub trait RandomElement: Copy {
        const SIZE: usize;
        fn from_bytes(bytes: &[u8]) -> Self;
    }

    impl RandomElement for u8 {
        const SIZE: usize = 1;
        fn from_bytes(bytes: &[u8]) -> Self {
            bytes[0]
        }
    }

    impl RandomElement for i8 {
        const SIZE: usize = 1;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0]])
        }
    }

    impl RandomElement for u16 {
        const SIZE: usize = 2;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0], bytes[1]])
        }
    }

    impl RandomElement for i16 {
        const SIZE: usize = 2;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0], bytes[1]])
        }
    }

    impl RandomElement for u32 {
        const SIZE: usize = 4;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        }
    }

    impl RandomElement for i32 {
        const SIZE: usize = 4;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
        }
    }

    /// Random bytes from the operating system, or on `wasm32` from the JavaScript host's
    /// `crypto.getRandomValues` (Node.js's, a browser's or a worker's).
    fn random_bytes(bytes: &mut [u8]) {
        #[cfg(not(target_arch = "wasm32"))]
        ::getrandom::fill(bytes).expect("the operating system provides random bytes");
        #[cfg(target_arch = "wasm32")]
        random_host::fill(bytes);
    }

    #[cfg(target_arch = "wasm32")]
    mod random_host {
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

    /// `crypto.getRandomValues(values)`: fills an integer typed array of at most 65536 bytes
    /// with cryptographically strong random values.
    pub fn get_random_values<T: RandomElement>(
        _: Crypto,
        values: &mut [T],
    ) -> Result<(), Error> {
        let size = values.len() * T::SIZE;
        if size > 65_536 {
            return Err(dom_exception(
                "QuotaExceededError",
                "The requested length exceeds 65,536 bytes",
            ));
        }
        let mut bytes = ::std::vec![0_u8; size];
        random_bytes(&mut bytes);
        for (value, chunk) in values.iter_mut().zip(bytes.chunks_exact(T::SIZE)) {
            *value = T::from_bytes(chunk);
        }
        Ok(())
    }

    /// `crypto.getRandomValues(new T(length))`: the filled array.
    pub fn random_array<T: RandomElement>(
        crypto: Crypto,
        mut values: Vec<T>,
    ) -> Result<Vec<T>, Error> {
        get_random_values(crypto, &mut values)?;
        Ok(values)
    }

    /// `crypto.randomUUID()`: a random version 4 UUID in lowercase hexadecimal.
    pub fn random_uuid(_: Crypto) -> Vec<u16> {
        let mut bytes = [0_u8; 16];
        random_bytes(&mut bytes);
        bytes[6] = (bytes[6] & 0x0F) | 0x40;
        bytes[8] = (bytes[8] & 0x3F) | 0x80;
        let mut out = Vec::with_capacity(36);
        for (index, byte) in bytes.iter().enumerate() {
            if matches!(index, 4 | 6 | 8 | 10) {
                out.push(u16::from(b'-'));
            }
            for nibble in [byte >> 4, byte & 0x0F] {
                out.push(u16::from(b"0123456789abcdef"[usize::from(nibble)]));
            }
        }
        out
    }
    // @end-helper

    // @helper host_subtle
    use super::__tsr_async::{Promise, host_ready};
    use ::std::sync::Arc;

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Hash {
        Sha1,
        Sha256,
        Sha384,
        Sha512,
    }

    /// A digest algorithm by its name, compared ignoring ASCII case as Web Crypto's algorithm
    /// normalization does.
    fn hash_named(name: &[u16]) -> Option<Hash> {
        let name: ::std::string::String = ::core::char::decode_utf16(name.iter().copied())
            .map(|c| c.unwrap_or(::core::char::REPLACEMENT_CHARACTER))
            .collect();
        [
            ("SHA-1", Hash::Sha1),
            ("SHA-256", Hash::Sha256),
            ("SHA-384", Hash::Sha384),
            ("SHA-512", Hash::Sha512),
        ]
        .into_iter()
        .find(|(known, _)| known.eq_ignore_ascii_case(&name))
        .map(|(_, hash)| hash)
    }

    fn unrecognized() -> Error {
        dom_exception("NotSupportedError", "Unrecognized algorithm name")
    }

    fn hash_bytes(hash: Hash, data: &[u8]) -> Vec<u8> {
        use ::sha2::Digest;
        match hash {
            Hash::Sha1 => ::sha1::Sha1::digest(data).to_vec(),
            Hash::Sha256 => ::sha2::Sha256::digest(data).to_vec(),
            Hash::Sha384 => ::sha2::Sha384::digest(data).to_vec(),
            Hash::Sha512 => ::sha2::Sha512::digest(data).to_vec(),
        }
    }

    /// Key usages, as the bits the compiler passes.
    pub const ENCRYPT: u32 = 1;
    pub const DECRYPT: u32 = 2;
    pub const SIGN: u32 = 4;
    pub const VERIFY: u32 = 8;
    pub const DERIVE_KEY: u32 = 16;
    pub const DERIVE_BITS: u32 = 32;
    pub const WRAP_KEY: u32 = 64;
    pub const UNWRAP_KEY: u32 = 128;

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Algorithm {
        AesCbc,
        AesCtr,
        AesGcm,
        AesKw,
        Hmac(Hash),
        Pbkdf2,
        Hkdf,
    }

    #[derive(Debug)]
    struct KeyData {
        algorithm: Algorithm,
        secret: Vec<u8>,
        extractable: bool,
        usages: u32,
    }

    /// A `CryptoKey`: a shared handle, compared by identity.
    #[derive(Clone, Debug)]
    pub struct CryptoKey(Arc<KeyData>);

    impl PartialEq for CryptoKey {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    pub fn key_type(_key: CryptoKey) -> Vec<u16> {
        "secret".encode_utf16().collect()
    }

    pub fn key_algorithm_name(key: CryptoKey) -> Vec<u16> {
        let name = match key.0.algorithm {
            Algorithm::AesCbc => "AES-CBC",
            Algorithm::AesCtr => "AES-CTR",
            Algorithm::AesGcm => "AES-GCM",
            Algorithm::AesKw => "AES-KW",
            Algorithm::Hmac(_) => "HMAC",
            Algorithm::Pbkdf2 => "PBKDF2",
            Algorithm::Hkdf => "HKDF",
        };
        name.encode_utf16().collect()
    }

    pub fn key_extractable(key: CryptoKey) -> bool {
        key.0.extractable
    }

    pub fn key_usages(key: CryptoKey) -> Vec<Vec<u16>> {
        let mut out = Vec::new();
        for (bit, name) in [
            (ENCRYPT, "encrypt"),
            (DECRYPT, "decrypt"),
            (SIGN, "sign"),
            (VERIFY, "verify"),
            (DERIVE_KEY, "deriveKey"),
            (DERIVE_BITS, "deriveBits"),
            (WRAP_KEY, "wrapKey"),
            (UNWRAP_KEY, "unwrapKey"),
        ] {
            if key.0.usages & bit != 0 {
                out.push(name.encode_utf16().collect());
            }
        }
        out
    }

    /// A promise rejected one job after it is made, as Node.js's checks after its first
    /// `await` reject.
    fn rejected_later<T: Clone + Send + 'static>(error: Error) -> Promise<T> {
        Promise::resolved(()).then(move |()| Err(error), Err)
    }

    /// `crypto.subtle.digest(algorithm, data)`.
    pub fn digest(_: Subtle, algorithm: &[u16], data: &[u8]) -> Promise<Vec<u8>> {
        match hash_named(algorithm) {
            Some(hash) => host_ready(Ok(hash_bytes(hash, data))),
            None => Promise::rejected(unrecognized()),
        }
    }

    fn secret_key(algorithm: Algorithm, secret: &[u8], extractable: bool, usages: u32) -> CryptoKey {
        CryptoKey(Arc::new(KeyData {
            algorithm,
            secret: secret.to_vec(),
            extractable,
            usages,
        }))
    }

    fn import_aes(algorithm: Algorithm, key: &[u8], extractable: bool, usages: u32) -> Promise<CryptoKey> {
        let allowed = if algorithm == Algorithm::AesKw {
            WRAP_KEY | UNWRAP_KEY
        } else {
            ENCRYPT | DECRYPT | WRAP_KEY | UNWRAP_KEY
        };
        if usages & !allowed != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for an AES key",
            ));
        }
        if !matches!(key.len(), 16 | 24 | 32) {
            return Promise::rejected(dom_exception("DataError", "Invalid key length"));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(algorithm, key, extractable, usages))
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-CBC' }, extractable, usages)`.
    pub fn import_aes_cbc(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesCbc, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-CTR' }, extractable, usages)`.
    pub fn import_aes_ctr(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesCtr, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, extractable, usages)`.
    pub fn import_aes_gcm(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesGcm, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-KW' }, extractable, usages)`.
    pub fn import_aes_kw(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesKw, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, 'PBKDF2', extractable, usages)`.
    pub fn import_pbkdf2(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        if extractable {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "PBKDF2 keys are not extractable",
            ));
        }
        if usages & !(DERIVE_KEY | DERIVE_BITS) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for a PBKDF2 key",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(Algorithm::Pbkdf2, key, false, usages))
    }

    /// `crypto.subtle.importKey('raw', key, 'HKDF', extractable, usages)`.
    pub fn import_hkdf(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        if extractable {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "HKDF keys are not extractable",
            ));
        }
        if usages & !(DERIVE_KEY | DERIVE_BITS) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for a HKDF key",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(Algorithm::Hkdf, key, false, usages))
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'HMAC', hash }, extractable, usages)`.
    pub fn import_hmac(
        _: Subtle,
        key: &[u8],
        hash: &[u16],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        if usages & !(SIGN | VERIFY) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for HMAC key",
            ));
        }
        if key.is_empty() {
            return Promise::rejected(dom_exception(
                "DataError",
                "Zero-length key is not supported",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(Algorithm::Hmac(hash), key, extractable, usages))
    }

    /// `crypto.subtle.exportKey('raw', key)`.
    pub fn export_key_raw(_: Subtle, key: CryptoKey) -> Promise<Vec<u8>> {
        if !key.0.extractable {
            return Promise::rejected(dom_exception(
                "InvalidAccessException",
                "key is not extractable",
            ));
        }
        if matches!(key.0.algorithm, Algorithm::Pbkdf2 | Algorithm::Hkdf) {
            return Promise::rejected(dom_exception(
                "NotSupportedError",
                "Unable to export a KDF key",
            ));
        }
        host_ready(Ok(key.0.secret.clone()))
    }

    fn operation_failed() -> Error {
        dom_exception(
            "OperationError",
            "The operation failed for an operation-specific reason",
        )
    }

    fn aes_cbc(
        key: CryptoKey,
        usage: u32,
        iv: &[u8],
        data: &[u8],
    ) -> Result<impl FnOnce() -> Result<Vec<u8>, Error>, Promise<Vec<u8>>> {
        if iv.len() != 16 {
            return Err(Promise::rejected(dom_exception(
                "OperationError",
                "algorithm.iv must contain exactly 16 bytes",
            )));
        }
        if key.0.algorithm != Algorithm::AesCbc || key.0.usages & usage == 0 {
            return Err(rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            )));
        }
        let key = key.0;
        let iv: [u8; 16] = iv.try_into().expect("checked length");
        let data = data.to_vec();
        Ok(move || {
            use ::cbc::cipher::{BlockDecryptMut, BlockEncryptMut, KeyIvInit};
            use ::cbc::cipher::block_padding::Pkcs7;
            macro_rules! run {
                ($cipher:ty) => {
                    if usage == ENCRYPT {
                        Ok(::cbc::Encryptor::<$cipher>::new_from_slices(&key.secret, &iv)
                            .expect("checked key and IV lengths")
                            .encrypt_padded_vec_mut::<Pkcs7>(&data))
                    } else {
                        ::cbc::Decryptor::<$cipher>::new_from_slices(&key.secret, &iv)
                            .expect("checked key and IV lengths")
                            .decrypt_padded_vec_mut::<Pkcs7>(&data)
                            .map_err(|_| operation_failed())
                    }
                };
            }
            match key.secret.len() {
                16 => run!(::aes::Aes128),
                24 => run!(::aes::Aes192),
                _ => run!(::aes::Aes256),
            }
        })
    }

    /// `crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, data)`: PKCS #7 padded.
    pub fn encrypt_aes_cbc(
        _: Subtle,
        iv: &[u8],
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        match aes_cbc(key, ENCRYPT, iv, data) {
            Ok(run) => host_ready(run()),
            Err(rejected) => rejected,
        }
    }

    /// `crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, data)`: rejects unless the data is
    /// whole blocks ending in valid PKCS #7 padding.
    pub fn decrypt_aes_cbc(
        _: Subtle,
        iv: &[u8],
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        match aes_cbc(key, DECRYPT, iv, data) {
            Ok(run) => host_ready(run()),
            Err(rejected) => rejected,
        }
    }

    fn hmac(hash: Hash, secret: &[u8], data: &[u8]) -> Vec<u8> {
        use ::hmac::{Mac, SimpleHmac};
        macro_rules! run {
            ($digest:ty) => {{
                let mut mac = <SimpleHmac<$digest> as Mac>::new_from_slice(secret)
                    .expect("HMAC takes keys of any length");
                mac.update(data);
                mac.finalize().into_bytes().to_vec()
            }};
        }
        match hash {
            Hash::Sha1 => run!(::sha1::Sha1),
            Hash::Sha256 => run!(::sha2::Sha256),
            Hash::Sha384 => run!(::sha2::Sha384),
            Hash::Sha512 => run!(::sha2::Sha512),
        }
    }

    fn hmac_key(key: &CryptoKey, usage: u32, verb: &str) -> Result<Hash, Error> {
        match key.0.algorithm {
            Algorithm::Hmac(hash) if key.0.usages & usage != 0 => Ok(hash),
            _ => Err(dom_exception(
                "InvalidAccessError",
                &::std::format!("Unable to use this key to {verb}"),
            )),
        }
    }

    /// `crypto.subtle.sign('HMAC', key, data)`.
    pub fn sign_hmac(_: Subtle, key: CryptoKey, data: &[u8]) -> Promise<Vec<u8>> {
        match hmac_key(&key, SIGN, "sign") {
            Ok(hash) => host_ready(Ok(hmac(hash, &key.0.secret, data))),
            Err(error) => rejected_later(error),
        }
    }

    /// `crypto.subtle.verify('HMAC', key, signature, data)`: compared in constant time.
    pub fn verify_hmac(
        _: Subtle,
        key: CryptoKey,
        signature: &[u8],
        data: &[u8],
    ) -> Promise<bool> {
        match hmac_key(&key, VERIFY, "verify") {
            Ok(hash) => {
                let expected = hmac(hash, &key.0.secret, data);
                let same = expected.len() == signature.len()
                    && expected
                        .iter()
                        .zip(signature)
                        .fold(0_u8, |difference, (a, b)| difference | (a ^ b))
                        == 0;
                host_ready(Ok(same))
            }
            Err(error) => rejected_later(error),
        }
    }

    fn increment_counter(counter: &mut [u8; 16], bits: u32) {
        let full_bytes = (bits / 8) as usize;
        let rem_bits = bits % 8;
        let mut carry = 1u16;
        for i in 0..full_bytes {
            let idx = 15 - i;
            let sum = u16::from(counter[idx]) + carry;
            counter[idx] = (sum & 0xFF) as u8;
            carry = sum >> 8;
        }
        if rem_bits > 0 && full_bytes < 16 {
            let idx = 15 - full_bytes;
            let mask = ((1u16 << rem_bits) - 1) as u8;
            let low = counter[idx] & mask;
            let high = counter[idx] & !mask;
            let next = low.wrapping_add(carry as u8) & mask;
            counter[idx] = high | next;
        }
    }

    fn aes_ctr_run(
        key: CryptoKey,
        usage: u32,
        counter: &[u8],
        length: f64,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        if counter.len() != 16 {
            return Promise::rejected(dom_exception(
                "OperationError",
                "algorithm.counter must contain exactly 16 bytes",
            ));
        }
        if !length.is_finite() || length.fract() != 0.0 || !(1.0..=128.0).contains(&length) {
            return Promise::rejected(dom_exception(
                "OperationError",
                "AES-CTR algorithm.length must be between 1 and 128",
            ));
        }
        if key.0.algorithm != Algorithm::AesCtr || key.0.usages & usage == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        let bits = length as u32;
        let mut ctr: [u8; 16] = counter.try_into().expect("checked length");
        let mut out = data.to_vec();
        use ::aes::cipher::{BlockEncrypt, KeyInit};
        macro_rules! run_ctr {
            ($cipher:ty) => {{
                let cipher = <$cipher>::new_from_slice(&key.0.secret).expect("checked key length");
                for chunk in out.chunks_mut(16) {
                    let mut block = ::aes::Block::from(ctr);
                    cipher.encrypt_block(&mut block);
                    for (b, k) in chunk.iter_mut().zip(block.iter()) {
                        *b ^= *k;
                    }
                    increment_counter(&mut ctr, bits);
                }
            }};
        }
        match key.0.secret.len() {
            16 => run_ctr!(::aes::Aes128),
            24 => run_ctr!(::aes::Aes192),
            _ => run_ctr!(::aes::Aes256),
        }
        host_ready(Ok(out))
    }

    /// `crypto.subtle.encrypt({ name: 'AES-CTR', counter, length }, key, data)`.
    pub fn encrypt_aes_ctr(
        _: Subtle,
        counter: &[u8],
        length: f64,
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        aes_ctr_run(key, ENCRYPT, counter, length, data)
    }

    /// `crypto.subtle.decrypt({ name: 'AES-CTR', counter, length }, key, data)`.
    pub fn decrypt_aes_ctr(
        _: Subtle,
        counter: &[u8],
        length: f64,
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        aes_ctr_run(key, DECRYPT, counter, length, data)
    }

    fn aes_encrypt_block(secret: &[u8], input: [u8; 16]) -> [u8; 16] {
        use ::aes::cipher::{BlockEncrypt, KeyInit};
        let mut block = ::aes::Block::from(input);
        match secret.len() {
            16 => ::aes::Aes128::new_from_slice(secret).expect("checked").encrypt_block(&mut block),
            24 => ::aes::Aes192::new_from_slice(secret).expect("checked").encrypt_block(&mut block),
            _ => ::aes::Aes256::new_from_slice(secret).expect("checked").encrypt_block(&mut block),
        }
        block.into()
    }

    fn aes_decrypt_block(secret: &[u8], input: [u8; 16]) -> [u8; 16] {
        use ::aes::cipher::{BlockDecrypt, KeyInit};
        let mut block = ::aes::Block::from(input);
        match secret.len() {
            16 => ::aes::Aes128::new_from_slice(secret).expect("checked").decrypt_block(&mut block),
            24 => ::aes::Aes192::new_from_slice(secret).expect("checked").decrypt_block(&mut block),
            _ => ::aes::Aes256::new_from_slice(secret).expect("checked").decrypt_block(&mut block),
        }
        block.into()
    }

    fn gf128_mul(x: u128, y: u128) -> u128 {
        let mut z: u128 = 0;
        let mut v: u128 = y;
        for i in 0..128 {
            if (x >> (127 - i)) & 1 != 0 {
                z ^= v;
            }
            let lsb = v & 1;
            v >>= 1;
            if lsb != 0 {
                v ^= 0xe100_0000_0000_0000_0000_0000_0000_0000_u128;
            }
        }
        z
    }

    fn ghash(h: u128, aad: &[u8], ct: &[u8]) -> [u8; 16] {
        let mut y: u128 = 0;
        let feed = |y: &mut u128, data: &[u8]| {
            for chunk in data.chunks(16) {
                let mut block = [0u8; 16];
                block[..chunk.len()].copy_from_slice(chunk);
                *y = gf128_mul(*y ^ u128::from_be_bytes(block), h);
            }
        };
        feed(&mut y, aad);
        feed(&mut y, ct);
        let mut len_block = [0u8; 16];
        len_block[..8].copy_from_slice(&((aad.len() as u64).wrapping_mul(8)).to_be_bytes());
        len_block[8..].copy_from_slice(&((ct.len() as u64).wrapping_mul(8)).to_be_bytes());
        y = gf128_mul(y ^ u128::from_be_bytes(len_block), h);
        y.to_be_bytes()
    }

    fn inc32(block: &mut [u8; 16]) {
        let ctr = u32::from_be_bytes([block[12], block[13], block[14], block[15]]).wrapping_add(1);
        block[12..16].copy_from_slice(&ctr.to_be_bytes());
    }

    fn gctr(secret: &[u8], mut cb: [u8; 16], data: &[u8]) -> Vec<u8> {
        let mut out = data.to_vec();
        for chunk in out.chunks_mut(16) {
            let ks = aes_encrypt_block(secret, cb);
            for (b, k) in chunk.iter_mut().zip(ks.iter()) {
                *b ^= *k;
            }
            inc32(&mut cb);
        }
        out
    }

    fn check_gcm_tag_len(tag_length: f64) -> Result<usize, Error> {
        if !tag_length.is_finite() || tag_length.fract() != 0.0 {
            return Err(dom_exception(
                "OperationError",
                &::std::format!("{tag_length} is not a valid AES-GCM tag length"),
            ));
        }
        let bits = tag_length as u32;
        if matches!(bits, 32 | 64 | 96 | 104 | 112 | 120 | 128) {
            Ok((bits / 8) as usize)
        } else {
            Err(dom_exception(
                "OperationError",
                &::std::format!("{bits} is not a valid AES-GCM tag length"),
            ))
        }
    }

    fn gcm_j0(h: u128, iv: &[u8]) -> [u8; 16] {
        if iv.len() == 12 {
            let mut j0 = [0u8; 16];
            j0[..12].copy_from_slice(iv);
            j0[15] = 1;
            j0
        } else {
            ghash(h, &[], iv)
        }
    }

    /// `crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData?, tagLength? }, key, data)`.
    #[allow(clippy::too_many_arguments)]
    pub fn encrypt_aes_gcm(
        _: Subtle,
        iv: &[u8],
        aad: &[u8],
        tag_length: f64,
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        let tag_bytes = match check_gcm_tag_len(tag_length) {
            Ok(n) => n,
            Err(e) => return Promise::rejected(e),
        };
        if iv.is_empty() {
            return Promise::rejected(operation_failed());
        }
        if key.0.algorithm != Algorithm::AesGcm || key.0.usages & ENCRYPT == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        let h = u128::from_be_bytes(aes_encrypt_block(&key.0.secret, [0u8; 16]));
        let j0 = gcm_j0(h, iv);
        let mut cb = j0;
        inc32(&mut cb);
        let mut ct = gctr(&key.0.secret, cb, data);
        let s = ghash(h, aad, &ct);
        let full_tag = gctr(&key.0.secret, j0, &s);
        ct.extend_from_slice(&full_tag[..tag_bytes]);
        host_ready(Ok(ct))
    }

    /// `crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData?, tagLength? }, key, data)`.
    #[allow(clippy::too_many_arguments)]
    pub fn decrypt_aes_gcm(
        _: Subtle,
        iv: &[u8],
        aad: &[u8],
        tag_length: f64,
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        let tag_bytes = match check_gcm_tag_len(tag_length) {
            Ok(n) => n,
            Err(e) => return Promise::rejected(e),
        };
        if iv.is_empty() {
            return Promise::rejected(operation_failed());
        }
        if key.0.algorithm != Algorithm::AesGcm || key.0.usages & DECRYPT == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        if data.len() < tag_bytes {
            return host_ready(Err(operation_failed()));
        }
        let (ct, tag) = data.split_at(data.len() - tag_bytes);
        let h = u128::from_be_bytes(aes_encrypt_block(&key.0.secret, [0u8; 16]));
        let j0 = gcm_j0(h, iv);
        let s = ghash(h, aad, ct);
        let full_tag = gctr(&key.0.secret, j0, &s);
        let diff = full_tag[..tag_bytes]
            .iter()
            .zip(tag.iter())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b));
        if diff != 0 {
            return host_ready(Err(operation_failed()));
        }
        let mut cb = j0;
        inc32(&mut cb);
        host_ready(Ok(gctr(&key.0.secret, cb, ct)))
    }

    fn aes_kw_wrap_bytes(kek: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, Error> {
        if plaintext.len() < 16 || !plaintext.len().is_multiple_of(8) {
            return Err(operation_failed());
        }
        let n = plaintext.len() / 8;
        let mut a = 0xA6A6_A6A6_A6A6_A6A6_u64.to_be_bytes();
        let mut r: Vec<[u8; 8]> = plaintext.as_chunks::<8>().0.to_vec();
        for j in 0..6u64 {
            for (idx, ri) in r.iter_mut().enumerate() {
                let mut block = [0u8; 16];
                block[..8].copy_from_slice(&a);
                block[8..].copy_from_slice(ri);
                let b = aes_encrypt_block(kek, block);
                let t = (n as u64) * j + (idx as u64) + 1;
                let msb = u64::from_be_bytes(b[..8].try_into().expect("8 bytes")) ^ t;
                a = msb.to_be_bytes();
                ri.copy_from_slice(&b[8..]);
            }
        }
        let mut out = Vec::with_capacity(8 + plaintext.len());
        out.extend_from_slice(&a);
        for ri in r {
            out.extend_from_slice(&ri);
        }
        Ok(out)
    }

    fn aes_kw_unwrap_bytes(kek: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, Error> {
        if ciphertext.len() < 24 || !ciphertext.len().is_multiple_of(8) {
            return Err(operation_failed());
        }
        let n = ciphertext.len() / 8 - 1;
        let mut a: [u8; 8] = ciphertext[..8].try_into().expect("8 bytes");
        let mut r: Vec<[u8; 8]> = ciphertext[8..].as_chunks::<8>().0.to_vec();
        for j in (0..6u64).rev() {
            for idx in (0..n).rev() {
                let t = (n as u64) * j + (idx as u64) + 1;
                let mut block = [0u8; 16];
                let a_xor = u64::from_be_bytes(a) ^ t;
                block[..8].copy_from_slice(&a_xor.to_be_bytes());
                block[8..].copy_from_slice(&r[idx]);
                let b = aes_decrypt_block(kek, block);
                a.copy_from_slice(&b[..8]);
                r[idx].copy_from_slice(&b[8..]);
            }
        }
        let expected = 0xA6A6_A6A6_A6A6_A6A6_u64.to_be_bytes();
        let diff = a.iter().zip(expected.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y));
        if diff != 0 {
            return Err(operation_failed());
        }
        let mut out = Vec::with_capacity(n * 8);
        for ri in r {
            out.extend_from_slice(&ri);
        }
        Ok(out)
    }

    /// `crypto.subtle.wrapKey('raw', key, wrappingKey, 'AES-KW')`.
    pub fn wrap_key_aes_kw(_: Subtle, key: CryptoKey, wrapping_key: CryptoKey) -> Promise<Vec<u8>> {
        if !key.0.extractable {
            return Promise::rejected(dom_exception(
                "InvalidAccessException",
                "key is not extractable",
            ));
        }
        if matches!(key.0.algorithm, Algorithm::Pbkdf2 | Algorithm::Hkdf) {
            return Promise::rejected(dom_exception(
                "NotSupportedError",
                "Unable to export a KDF key",
            ));
        }
        if wrapping_key.0.algorithm != Algorithm::AesKw || wrapping_key.0.usages & WRAP_KEY == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        host_ready(aes_kw_wrap_bytes(&wrapping_key.0.secret, &key.0.secret))
    }

    fn aes_alg_from_kind(kind: f64) -> Algorithm {
        match kind as u32 {
            1 => Algorithm::AesCtr,
            2 => Algorithm::AesGcm,
            3 => Algorithm::AesKw,
            _ => Algorithm::AesCbc,
        }
    }

    /// `crypto.subtle.unwrapKey('raw', wrapped, unwrappingKey, 'AES-KW', targetAlg, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn unwrap_key_aes_kw_aes(
        _: Subtle,
        wrapped: &[u8],
        unwrapping_key: CryptoKey,
        alg_kind: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        if unwrapping_key.0.algorithm != Algorithm::AesKw || unwrapping_key.0.usages & UNWRAP_KEY == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        match aes_kw_unwrap_bytes(&unwrapping_key.0.secret, wrapped) {
            Ok(raw) => import_aes(aes_alg_from_kind(alg_kind), &raw, extractable, usages),
            Err(e) => host_ready(Err(e)),
        }
    }

    /// `crypto.subtle.unwrapKey('raw', wrapped, unwrappingKey, 'AES-KW', { name: 'HMAC', hash }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn unwrap_key_aes_kw_hmac(
        subtle: Subtle,
        wrapped: &[u8],
        unwrapping_key: CryptoKey,
        hash: &[u16],
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        if unwrapping_key.0.algorithm != Algorithm::AesKw || unwrapping_key.0.usages & UNWRAP_KEY == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        match aes_kw_unwrap_bytes(&unwrapping_key.0.secret, wrapped) {
            Ok(raw) => import_hmac(subtle, &raw, hash, extractable, usages),
            Err(e) => host_ready(Err(e)),
        }
    }

    fn hash_len(hash: Hash) -> usize {
        match hash {
            Hash::Sha1 => 20,
            Hash::Sha256 => 32,
            Hash::Sha384 => 48,
            Hash::Sha512 => 64,
        }
    }

    fn pbkdf2_bytes(hash: Hash, password: &[u8], salt: &[u8], iterations: u32, out_len: usize) -> Vec<u8> {
        let hlen = hash_len(hash);
        let blocks = out_len.div_ceil(hlen);
        let mut out = Vec::with_capacity(blocks * hlen);
        for block_idx in 1..=(blocks as u32) {
            let mut input = Vec::with_capacity(salt.len() + 4);
            input.extend_from_slice(salt);
            input.extend_from_slice(&block_idx.to_be_bytes());
            let mut u = hmac(hash, password, &input);
            let mut t = u.clone();
            for _ in 1..iterations {
                u = hmac(hash, password, &u);
                for (tb, ub) in t.iter_mut().zip(u.iter()) {
                    *tb ^= *ub;
                }
            }
            out.extend_from_slice(&t);
        }
        out.truncate(out_len);
        out
    }

    fn hkdf_bytes(hash: Hash, ikm: &[u8], salt: &[u8], info: &[u8], out_len: usize) -> Result<Vec<u8>, Error> {
        let hlen = hash_len(hash);
        if out_len > 255 * hlen {
            return Err(dom_exception(
                "OperationError",
                "The length provided for HKDF is too large",
            ));
        }
        let zeros = ::std::vec![0u8; hlen];
        let prk = hmac(hash, if salt.is_empty() { &zeros } else { salt }, ikm);
        let blocks = out_len.div_ceil(hlen);
        let mut out = Vec::with_capacity(blocks * hlen);
        let mut prev = Vec::new();
        for i in 1..=(blocks as u8) {
            let mut input = Vec::with_capacity(prev.len() + info.len() + 1);
            input.extend_from_slice(&prev);
            input.extend_from_slice(info);
            input.push(i);
            prev = hmac(hash, &prk, &input);
            out.extend_from_slice(&prev);
        }
        out.truncate(out_len);
        Ok(out)
    }

    fn check_kdf_length(bits: f64) -> Result<usize, Error> {
        if !bits.is_finite() || bits < 0.0 || bits.fract() != 0.0 || !(bits as u64).is_multiple_of(8) {
            return Err(dom_exception(
                "OperationError",
                "length must be a non-negative multiple of 8",
            ));
        }
        Ok((bits as usize) / 8)
    }

    /// `crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash }, baseKey, length)`.
    pub fn derive_bits_pbkdf2(
        _: Subtle,
        salt: &[u8],
        iterations: f64,
        hash: &[u16],
        key: CryptoKey,
        length: f64,
    ) -> Promise<Vec<u8>> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        if !iterations.is_finite() || iterations < 1.0 || iterations.fract() != 0.0 {
            return Promise::rejected(dom_exception(
                "NotSupportedError",
                "iterations must be a positive integer",
            ));
        }
        let out_len = match check_kdf_length(length) {
            Ok(n) => n,
            Err(e) => return Promise::rejected(e),
        };
        if key.0.algorithm != Algorithm::Pbkdf2 || key.0.usages & DERIVE_BITS == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        host_ready(Ok(pbkdf2_bytes(hash, &key.0.secret, salt, iterations as u32, out_len)))
    }

    /// `crypto.subtle.deriveBits({ name: 'HKDF', hash, salt, info }, baseKey, length)`.
    pub fn derive_bits_hkdf(
        _: Subtle,
        hash: &[u16],
        salt: &[u8],
        info: &[u8],
        key: CryptoKey,
        length: f64,
    ) -> Promise<Vec<u8>> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        let out_len = match check_kdf_length(length) {
            Ok(n) => n,
            Err(e) => return Promise::rejected(e),
        };
        if key.0.algorithm != Algorithm::Hkdf || key.0.usages & DERIVE_BITS == 0 {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        host_ready(hkdf_bytes(hash, &key.0.secret, salt, info, out_len))
    }

    /// `crypto.subtle.deriveKey({ name: 'PBKDF2', ... }, baseKey, { name: 'AES-*', length }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_key_pbkdf2_aes(
        _: Subtle,
        salt: &[u8],
        iterations: f64,
        hash: &[u16],
        key: CryptoKey,
        alg_kind: f64,
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        if !iterations.is_finite() || iterations < 1.0 || iterations.fract() != 0.0 {
            return Promise::rejected(dom_exception("NotSupportedError", "iterations must be a positive integer"));
        }
        let out_len = match check_kdf_length(length) {
            Ok(n) if matches!(n, 16 | 24 | 32) => n,
            _ => return Promise::rejected(dom_exception("OperationError", "AES key length must be 128, 192, or 256 bits")),
        };
        if key.0.algorithm != Algorithm::Pbkdf2 || key.0.usages & DERIVE_KEY == 0 {
            return rejected_later(dom_exception("InvalidAccessError", "The requested operation is not valid for the provided key"));
        }
        let derived = pbkdf2_bytes(hash, &key.0.secret, salt, iterations as u32, out_len);
        import_aes(aes_alg_from_kind(alg_kind), &derived, extractable, usages)
    }

    /// `crypto.subtle.deriveKey({ name: 'HKDF', ... }, baseKey, { name: 'AES-*', length }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_key_hkdf_aes(
        _: Subtle,
        hash: &[u16],
        salt: &[u8],
        info: &[u8],
        key: CryptoKey,
        alg_kind: f64,
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        let out_len = match check_kdf_length(length) {
            Ok(n) if matches!(n, 16 | 24 | 32) => n,
            _ => return Promise::rejected(dom_exception("OperationError", "AES key length must be 128, 192, or 256 bits")),
        };
        if key.0.algorithm != Algorithm::Hkdf || key.0.usages & DERIVE_KEY == 0 {
            return rejected_later(dom_exception("InvalidAccessError", "The requested operation is not valid for the provided key"));
        }
        match hkdf_bytes(hash, &key.0.secret, salt, info, out_len) {
            Ok(derived) => import_aes(aes_alg_from_kind(alg_kind), &derived, extractable, usages),
            Err(e) => Promise::rejected(e),
        }
    }

    fn hmac_derived_byte_len(hash: Hash, length: f64) -> Result<usize, Error> {
        if length == 0.0 {
            Ok(match hash {
                Hash::Sha1 | Hash::Sha256 => 64,
                Hash::Sha384 | Hash::Sha512 => 128,
            })
        } else {
            check_kdf_length(length)
        }
    }

    /// `crypto.subtle.deriveKey({ name: 'PBKDF2', ... }, baseKey, { name: 'HMAC', hash, length? }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_key_pbkdf2_hmac(
        subtle: Subtle,
        salt: &[u8],
        iterations: f64,
        kdf_hash: &[u16],
        key: CryptoKey,
        hmac_hash: &[u16],
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(kdf_h) = hash_named(kdf_hash) else {
            return Promise::rejected(unrecognized());
        };
        let Some(hmac_h) = hash_named(hmac_hash) else {
            return Promise::rejected(unrecognized());
        };
        if !iterations.is_finite() || iterations < 1.0 || iterations.fract() != 0.0 {
            return Promise::rejected(dom_exception("NotSupportedError", "iterations must be a positive integer"));
        }
        let out_len = match hmac_derived_byte_len(hmac_h, length) {
            Ok(n) if n > 0 => n,
            Ok(_) => return Promise::rejected(dom_exception("OperationError", "HMAC key length must be a positive integer")),
            Err(e) => return Promise::rejected(e),
        };
        if key.0.algorithm != Algorithm::Pbkdf2 || key.0.usages & DERIVE_KEY == 0 {
            return rejected_later(dom_exception("InvalidAccessError", "The requested operation is not valid for the provided key"));
        }
        let derived = pbkdf2_bytes(kdf_h, &key.0.secret, salt, iterations as u32, out_len);
        import_hmac(subtle, &derived, hmac_hash, extractable, usages)
    }

    /// `crypto.subtle.deriveKey({ name: 'HKDF', ... }, baseKey, { name: 'HMAC', hash, length? }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_key_hkdf_hmac(
        subtle: Subtle,
        kdf_hash: &[u16],
        salt: &[u8],
        info: &[u8],
        key: CryptoKey,
        hmac_hash: &[u16],
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(kdf_h) = hash_named(kdf_hash) else {
            return Promise::rejected(unrecognized());
        };
        let Some(hmac_h) = hash_named(hmac_hash) else {
            return Promise::rejected(unrecognized());
        };
        let out_len = match hmac_derived_byte_len(hmac_h, length) {
            Ok(n) if n > 0 => n,
            Ok(_) => return Promise::rejected(dom_exception("OperationError", "HMAC key length must be a positive integer")),
            Err(e) => return Promise::rejected(e),
        };
        if key.0.algorithm != Algorithm::Hkdf || key.0.usages & DERIVE_KEY == 0 {
            return rejected_later(dom_exception("InvalidAccessError", "The requested operation is not valid for the provided key"));
        }
        match hkdf_bytes(kdf_h, &key.0.secret, salt, info, out_len) {
            Ok(derived) => import_hmac(subtle, &derived, hmac_hash, extractable, usages),
            Err(e) => Promise::rejected(e),
        }
    }
    // @end-helper

    // @helper host_subtle_gen
    /// A new key's secret: random bytes from the operating system, or on `wasm32` from the
    /// JavaScript host's `crypto.getRandomValues`.
    fn secret_bytes(bytes: &mut [u8]) {
        #[cfg(not(target_arch = "wasm32"))]
        ::getrandom::fill(bytes).expect("the operating system provides random bytes");
        #[cfg(target_arch = "wasm32")]
        secret_host::fill(bytes);
    }

    #[cfg(target_arch = "wasm32")]
    mod secret_host {
        use ::wasm_bindgen::prelude::*;

        #[wasm_bindgen]
        unsafe extern "C" {
            #[wasm_bindgen(js_namespace = crypto, js_name = getRandomValues)]
            fn __tsr_get_random_values(bytes: &mut [u8]);
        }

        /// A key is at most 128 bytes, within one call's limit.
        pub(super) fn fill(bytes: &mut [u8]) {
            __tsr_get_random_values(bytes);
        }
    }

    /// `crypto.subtle.generateKey({ name: 'AES-CBC' | 'AES-CTR' | 'AES-GCM' | 'AES-KW', length }, extractable, usages)`.
    pub fn generate_aes_key(
        _: Subtle,
        alg_kind: f64,
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let alg = aes_alg_from_kind(alg_kind);
        let allowed = if alg == Algorithm::AesKw {
            WRAP_KEY | UNWRAP_KEY
        } else {
            ENCRYPT | DECRYPT | WRAP_KEY | UNWRAP_KEY
        };
        if usages & !allowed != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for an AES key",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when creating a key.",
            ));
        }
        let byte_len = match length {
            128.0 => 16,
            192.0 => 24,
            256.0 => 32,
            _ => {
                return Promise::rejected(dom_exception(
                    "OperationError",
                    "AES key length must be 128, 192, or 256 bits",
                ));
            }
        };
        let mut secret = ::std::vec![0u8; byte_len];
        secret_bytes(&mut secret);
        host_ready(Ok(secret_key(alg, &secret, extractable, usages)))
    }

    /// `crypto.subtle.generateKey({ name: 'HMAC', hash, length? }, extractable, usages)`.
    pub fn generate_hmac_key(
        _: Subtle,
        hash: &[u16],
        length: f64,
        extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        if usages & !(SIGN | VERIFY) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for HMAC key",
            ));
        }
        if usages == 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when creating a key.",
            ));
        }
        let byte_len = if length == 0.0 {
            match hash {
                Hash::Sha1 | Hash::Sha256 => 64,
                Hash::Sha384 | Hash::Sha512 => 128,
            }
        } else if length.is_finite() && length > 0.0 && length.fract() == 0.0 {
            (length as usize).div_ceil(8)
        } else {
            return Promise::rejected(dom_exception(
                "OperationError",
                "HMAC key length must be a positive integer",
            ));
        };
        let mut secret = ::std::vec![0u8; byte_len];
        secret_bytes(&mut secret);
        host_ready(Ok(secret_key(Algorithm::Hmac(hash), &secret, extractable, usages)))
    }
    // @end-helper
}
