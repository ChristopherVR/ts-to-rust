/// Web Crypto (`crypto.getRandomValues`, `crypto.randomUUID`, `crypto.subtle`), embedded in
/// generated code that uses it (see docs/language/host-apis.md).
///
/// Random bytes come from the operating system (`getrandom`); digests, HMAC and AES-CBC from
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

    fn random_bytes(bytes: &mut [u8]) {
        ::getrandom::fill(bytes).expect("the operating system provides random bytes");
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
        Hmac(Hash),
    }

    #[derive(Debug)]
    struct KeyData {
        algorithm: Algorithm,
        secret: Vec<u8>,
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

    fn secret_key(algorithm: Algorithm, secret: &[u8], usages: u32) -> CryptoKey {
        CryptoKey(Arc::new(KeyData {
            algorithm,
            secret: secret.to_vec(),
            usages,
        }))
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-CBC' }, extractable, usages)`.
    pub fn import_aes_cbc(
        _: Subtle,
        key: &[u8],
        _extractable: bool,
        usages: u32,
    ) -> Promise<CryptoKey> {
        if usages & !(ENCRYPT | DECRYPT | WRAP_KEY | UNWRAP_KEY) != 0 {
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
        Promise::resolved(secret_key(Algorithm::AesCbc, key, usages))
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'HMAC', hash }, extractable, usages)`.
    pub fn import_hmac(
        _: Subtle,
        key: &[u8],
        hash: &[u16],
        _extractable: bool,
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
        Promise::resolved(secret_key(Algorithm::Hmac(hash), key, usages))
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
    // @end-helper
}
