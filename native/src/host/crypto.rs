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

    impl RandomElement for u64 {
        const SIZE: usize = 8;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes(bytes[..8].try_into().expect("8 bytes"))
        }
    }

    impl RandomElement for i64 {
        const SIZE: usize = 8;
        fn from_bytes(bytes: &[u8]) -> Self {
            Self::from_ne_bytes(bytes[..8].try_into().expect("8 bytes"))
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

    /// `crypto.getRandomValues(values)` of a float array: Node.js throws a TypeMismatchError.
    pub fn reject_random_values<T>(_: Crypto, _: &mut [T]) -> Result<(), Error> {
        Err(dom_exception(
            "TypeMismatchError",
            "The data argument must be an integer-type TypedArray",
        ))
    }

    /// `crypto.getRandomValues(new Float64Array(length))`: a TypeMismatchError.
    pub fn reject_random_array<T>(crypto: Crypto, mut values: Vec<T>) -> Result<Vec<T>, Error> {
        reject_random_values(crypto, &mut values)?;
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
        /// Node.js's experimental SHA3 hashes (an `ExperimentalWarning` once per process for
        /// each, see `warn_experimental`).
        Sha3_256,
        Sha3_384,
        Sha3_512,
    }

    /// Node.js's experimental Web Crypto digests, in the order of `warn_experimental`'s flags.
    const EXPERIMENTAL: [&str; 5] = ["SHA3-256", "SHA3-384", "SHA3-512", "cSHAKE128", "cSHAKE256"];

    /// Node.js warns once per process for each experimental algorithm it normalizes, before
    /// it checks the parameters.
    fn warn_experimental(index: usize) {
        static WARNED: [::core::sync::atomic::AtomicBool; 5] = [
            ::core::sync::atomic::AtomicBool::new(false),
            ::core::sync::atomic::AtomicBool::new(false),
            ::core::sync::atomic::AtomicBool::new(false),
            ::core::sync::atomic::AtomicBool::new(false),
            ::core::sync::atomic::AtomicBool::new(false),
        ];
        if !WARNED[index].swap(true, ::core::sync::atomic::Ordering::Relaxed) {
            let known = EXPERIMENTAL[index];
            super::__tsr_async::emit_warning("ExperimentalWarning", ::std::format!(
                "The {known} Web Crypto API algorithm is an experimental feature and might change at any time"
            ));
        }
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
            ("SHA3-256", Hash::Sha3_256),
            ("SHA3-384", Hash::Sha3_384),
            ("SHA3-512", Hash::Sha3_512),
        ]
        .into_iter()
        .enumerate()
        .find(|(_, (known, _))| known.eq_ignore_ascii_case(&name))
        .map(|(index, (_, hash))| {
            if index >= 4 {
                warn_experimental(index - 4);
            }
            hash
        })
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
            Hash::Sha3_256 => ::sha3::Sha3_256::digest(data).to_vec(),
            Hash::Sha3_384 => ::sha3::Sha3_384::digest(data).to_vec(),
            Hash::Sha3_512 => ::sha3::Sha3_512::digest(data).to_vec(),
        }
    }

    /// Key usages: the compiler passes each as its code (1 to 8, in this order), and a key
    /// checks them as these bits.
    pub const ENCRYPT: u32 = 1;
    pub const DECRYPT: u32 = 2;
    pub const SIGN: u32 = 4;
    pub const VERIFY: u32 = 8;
    pub const DERIVE_KEY: u32 = 16;
    pub const DERIVE_BITS: u32 = 32;
    pub const WRAP_KEY: u32 = 64;
    pub const UNWRAP_KEY: u32 = 128;
    const USAGE_NAMES: [&str; 8] = [
        "encrypt",
        "decrypt",
        "sign",
        "verify",
        "deriveKey",
        "deriveBits",
        "wrapKey",
        "unwrapKey",
    ];

    fn usage_bit(code: u8) -> u32 {
        1 << (code - 1)
    }

    fn usage_bits(usages: &[u8]) -> u32 {
        usages.iter().fold(0, |bits, code| bits | usage_bit(*code))
    }

    /// The usages without repeats, in their first order (as `generateKey` keeps them).
    fn distinct_usages(usages: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        for code in usages {
            if !out.contains(code) {
                out.push(*code);
            }
        }
        out
    }

    /// The usages of `among` (in that order) that `usages` has: a generated key pair's half.
    fn usages_among(usages: &[u8], among: &[u32]) -> Vec<u8> {
        let bits = usage_bits(usages);
        among
            .iter()
            .filter(|bit| bits & **bit != 0)
            .map(|bit| bit.trailing_zeros() as u8 + 1)
            .collect()
    }

    /// A NIST curve of ECDSA and ECDH.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Curve {
        P256,
        P384,
        P521,
    }

    impl Curve {
        fn name(self) -> &'static str {
            match self {
                Curve::P256 => "P-256",
                Curve::P384 => "P-384",
                Curve::P521 => "P-521",
            }
        }
    }

    /// A named curve, compared exactly as Node.js does.
    fn curve_named(name: &[u16]) -> Option<Curve> {
        [Curve::P256, Curve::P384, Curve::P521]
            .into_iter()
            .find(|curve| curve.name().encode_utf16().eq(name.iter().copied()))
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Algorithm {
        AesCbc,
        AesCtr,
        AesGcm,
        AesKw,
        Hmac(Hash),
        Pbkdf2,
        Hkdf,
        Ecdsa(Curve),
        Ecdh(Curve),
        Ed25519,
        X25519,
        RsaOaep(Hash),
        RsaPss(Hash),
        RsaPkcs1(Hash),
    }

    impl Algorithm {
        fn name(self) -> &'static str {
            match self {
                Algorithm::AesCbc => "AES-CBC",
                Algorithm::AesCtr => "AES-CTR",
                Algorithm::AesGcm => "AES-GCM",
                Algorithm::AesKw => "AES-KW",
                Algorithm::Hmac(_) => "HMAC",
                Algorithm::Pbkdf2 => "PBKDF2",
                Algorithm::Hkdf => "HKDF",
                Algorithm::Ecdsa(_) => "ECDSA",
                Algorithm::Ecdh(_) => "ECDH",
                Algorithm::Ed25519 => "Ed25519",
                Algorithm::X25519 => "X25519",
                Algorithm::RsaOaep(_) => "RSA-OAEP",
                Algorithm::RsaPss(_) => "RSA-PSS",
                Algorithm::RsaPkcs1(_) => "RSASSA-PKCS1-v1_5",
            }
        }

        fn hash(self) -> Option<Hash> {
            match self {
                Algorithm::Hmac(hash)
                | Algorithm::RsaOaep(hash)
                | Algorithm::RsaPss(hash)
                | Algorithm::RsaPkcs1(hash) => Some(hash),
                _ => None,
            }
        }

        fn curve(self) -> Option<Curve> {
            match self {
                Algorithm::Ecdsa(curve) | Algorithm::Ecdh(curve) => Some(curve),
                _ => None,
            }
        }
    }

    fn hash_name(hash: Hash) -> &'static str {
        match hash {
            Hash::Sha1 => "SHA-1",
            Hash::Sha256 => "SHA-256",
            Hash::Sha384 => "SHA-384",
            Hash::Sha512 => "SHA-512",
            Hash::Sha3_256 => "SHA3-256",
            Hash::Sha3_384 => "SHA3-384",
            Hash::Sha3_512 => "SHA3-512",
        }
    }

    /// HMAC's default key length in bytes: the hash's block size. Node.js has none for the SHA3
    /// hashes, and requires an explicit length.
    fn hmac_default_bytes(hash: Hash) -> Result<usize, Error> {
        match hash {
            Hash::Sha1 | Hash::Sha256 => Ok(64),
            Hash::Sha384 | Hash::Sha512 => Ok(128),
            Hash::Sha3_256 | Hash::Sha3_384 | Hash::Sha3_512 => Err(dom_exception(
                "NotSupportedError",
                "Explicit algorithm length member is required",
            )),
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Kind {
        Secret,
        Public,
        Private,
    }

    #[derive(Debug)]
    struct KeyData {
        algorithm: Algorithm,
        kind: Kind,
        /// A secret key's bytes, an EC private scalar or an Ed25519/X25519 private key.
        secret: Vec<u8>,
        /// An EC public point (uncompressed) or an Ed25519/X25519 public key.
        public: Vec<u8>,
        /// An RSA key's big-endian integers: n and e, then d, p and q for a private key (e as
        /// the key's algorithm shows it).
        rsa: Vec<Vec<u8>>,
        /// `algorithm.length` of an AES or HMAC key, in bits.
        length: u32,
        extractable: bool,
        /// Usage codes, in the order (and with the repeats) `key.usages` shows.
        usages: Vec<u8>,
    }

    impl KeyData {
        fn allows(&self, usage: u32) -> bool {
            usage_bits(&self.usages) & usage != 0
        }
    }

    /// A `CryptoKey`: a shared handle, compared by identity.
    #[derive(Clone, Debug)]
    pub struct CryptoKey(Arc<KeyData>);

    impl PartialEq for CryptoKey {
        fn eq(&self, other: &Self) -> bool {
            Arc::ptr_eq(&self.0, &other.0)
        }
    }

    pub fn key_type(key: CryptoKey) -> Vec<u16> {
        let kind = match key.0.kind {
            Kind::Secret => "secret",
            Kind::Public => "public",
            Kind::Private => "private",
        };
        kind.encode_utf16().collect()
    }

    pub fn key_algorithm_name(key: CryptoKey) -> Vec<u16> {
        key.0.algorithm.name().encode_utf16().collect()
    }

    /// A member of the key's algorithm that a cast (`key.algorithm as EcKeyAlgorithm`) said it
    /// has: a cast that does not hold panics, as the compiler's other casts do.
    fn cast_member<T>(member: Option<T>, name: &str) -> T {
        member.unwrap_or_else(|| panic!("the key's algorithm has no {name} (a cast to its type does not hold)"))
    }

    /// `algorithm.length` (AES and HMAC keys).
    pub fn key_algorithm_length(key: CryptoKey) -> f64 {
        let length = match key.0.algorithm {
            Algorithm::AesCbc | Algorithm::AesCtr | Algorithm::AesGcm | Algorithm::AesKw | Algorithm::Hmac(_) => {
                Some(f64::from(key.0.length))
            }
            _ => None,
        };
        cast_member(length, "length")
    }

    /// `algorithm.namedCurve` (ECDSA, ECDH).
    pub fn key_algorithm_curve(key: CryptoKey) -> Vec<u16> {
        cast_member(key.0.algorithm.curve(), "namedCurve").name().encode_utf16().collect()
    }

    /// `algorithm.hash.name` (HMAC and RSA keys); other keys have no `hash`, and reading its
    /// `name` throws.
    pub fn key_algorithm_hash(key: CryptoKey) -> Result<Vec<u16>, Error> {
        match key.0.algorithm.hash() {
            Some(hash) => Ok(hash_name(hash).encode_utf16().collect()),
            None => Err(Error::new(
                "TypeError",
                "Cannot read properties of undefined (reading 'name')".encode_utf16().collect(),
            )),
        }
    }

    /// `algorithm.modulusLength` (RSA keys).
    pub fn key_algorithm_modulus_length(key: CryptoKey) -> f64 {
        let n = cast_member(key.0.rsa.first(), "modulusLength");
        let n = &n[n.iter().take_while(|byte| **byte == 0).count()..];
        let bits = n.first().map_or(0, |top| 8 * n.len() - top.leading_zeros() as usize);
        bits as f64
    }

    /// `algorithm.publicExponent` (RSA keys).
    pub fn key_algorithm_public_exponent(key: CryptoKey) -> Vec<u8> {
        cast_member(key.0.rsa.get(1), "publicExponent").clone()
    }

    pub fn key_extractable(key: CryptoKey) -> bool {
        key.0.extractable
    }

    pub fn key_usages(key: CryptoKey) -> Vec<Vec<u16>> {
        key.0
            .usages
            .iter()
            .map(|code| USAGE_NAMES[usize::from(code - 1)].encode_utf16().collect())
            .collect()
    }

    /// A promise rejected one job after it is made, as Node.js's checks after its first
    /// `await` reject.
    fn rejected_later<T: Clone + Send + 'static>(error: Error) -> Promise<T> {
        Promise::resolved(()).then(move |()| Err(error), Err)
    }

    /// `crypto.subtle.digest(algorithm, data)`. Node.js also digests with its experimental
    /// SHA3 algorithms (warning once per process for each) and rejects `cSHAKE128`/`cSHAKE256`
    /// named without the `length` they require.
    pub fn digest(_: Subtle, algorithm: &[u16], data: &[u8]) -> Promise<Vec<u8>> {
        if let Some(hash) = hash_named(algorithm) {
            return host_ready(Ok(hash_bytes(hash, data)));
        }
        let name: ::std::string::String = ::core::char::decode_utf16(algorithm.iter().copied())
            .map(|c| c.unwrap_or(::core::char::REPLACEMENT_CHARACTER))
            .collect();
        // The cSHAKE digests (the SHA3 ones are hashes, above): Node.js warns, then rejects
        // without their length.
        let Some(index) = EXPERIMENTAL
            .iter()
            .position(|known| known.eq_ignore_ascii_case(&name))
        else {
            return Promise::rejected(unrecognized());
        };
        warn_experimental(index);
        Promise::rejected(Error::coded(
            "TypeError",
            "ERR_MISSING_OPTION",
            "Failed to normalize algorithm: passed algorithm can not be converted to 'CShakeParams' because 'length' is required in 'CShakeParams'."
                .encode_utf16()
                .collect(),
        ))
    }

    fn new_key(algorithm: Algorithm, kind: Kind, extractable: bool, usages: &[u8]) -> KeyData {
        KeyData {
            algorithm,
            kind,
            secret: Vec::new(),
            public: Vec::new(),
            rsa: Vec::new(),
            length: 0,
            extractable,
            usages: usages.to_vec(),
        }
    }

    fn secret_key(algorithm: Algorithm, secret: &[u8], extractable: bool, usages: &[u8]) -> CryptoKey {
        sized_secret_key(algorithm, secret, secret.len() as u32 * 8, extractable, usages)
    }

    fn sized_secret_key(
        algorithm: Algorithm,
        secret: &[u8],
        length: u32,
        extractable: bool,
        usages: &[u8],
    ) -> CryptoKey {
        CryptoKey(Arc::new(KeyData {
            secret: secret.to_vec(),
            length,
            ..new_key(algorithm, Kind::Secret, extractable, usages)
        }))
    }

    /// A hash parameter: a SHA name, else Node.js's error for the dictionary it is in
    /// (`context`), which names other algorithms Web Crypto knows.
    fn hash_param(name: &[u16], context: &str) -> Result<Hash, Error> {
        if let Some(hash) = hash_named(name) {
            return Ok(hash);
        }
        let name: ::std::string::String = ::core::char::decode_utf16(name.iter().copied())
            .map(|c| c.unwrap_or(::core::char::REPLACEMENT_CHARACTER))
            .collect();
        const KNOWN: [&str; 21] = [
            "RSASSA-PKCS1-v1_5", "RSA-PSS", "RSA-OAEP", "ECDSA", "ECDH", "AES-CTR", "AES-CBC",
            "AES-GCM", "AES-KW", "HMAC", "HKDF", "PBKDF2", "Ed25519", "X25519", "Ed448", "X448",
            "MD5", "cSHAKE128", "cSHAKE256", "ChaCha20-Poly1305", "AES-OCB",
        ];
        if KNOWN.iter().any(|known| known.eq_ignore_ascii_case(&name)) {
            Err(dom_exception(
                "NotSupportedError",
                &::std::format!("Only SHA hashes are supported in {context}"),
            ))
        } else {
            Err(unrecognized())
        }
    }

    fn import_aes(algorithm: Algorithm, key: &[u8], extractable: bool, usages: &[u8]) -> Promise<CryptoKey> {
        let allowed = if algorithm == Algorithm::AesKw {
            WRAP_KEY | UNWRAP_KEY
        } else {
            ENCRYPT | DECRYPT | WRAP_KEY | UNWRAP_KEY
        };
        if usage_bits(usages) & !allowed != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for an AES key",
            ));
        }
        if !matches!(key.len(), 16 | 24 | 32) {
            return Promise::rejected(dom_exception("DataError", "Invalid key length"));
        }
        if usages.is_empty() {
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
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesCbc, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-CTR' }, extractable, usages)`.
    pub fn import_aes_ctr(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesCtr, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, extractable, usages)`.
    pub fn import_aes_gcm(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesGcm, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, { name: 'AES-KW' }, extractable, usages)`.
    pub fn import_aes_kw(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        import_aes(Algorithm::AesKw, key, extractable, usages)
    }

    /// `crypto.subtle.importKey('raw', key, 'PBKDF2', extractable, usages)`.
    pub fn import_pbkdf2(
        _: Subtle,
        key: &[u8],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        if extractable {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "PBKDF2 keys are not extractable",
            ));
        }
        if usage_bits(usages) & !(DERIVE_KEY | DERIVE_BITS) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for a PBKDF2 key",
            ));
        }
        if usages.is_empty() {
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
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        if extractable {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "HKDF keys are not extractable",
            ));
        }
        if usage_bits(usages) & !(DERIVE_KEY | DERIVE_BITS) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for a HKDF key",
            ));
        }
        if usages.is_empty() {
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
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let hash = match hash_param(hash, "HmacImportParams") {
            Ok(hash) => hash,
            Err(error) => return Promise::rejected(error),
        };
        if usage_bits(usages) & !(SIGN | VERIFY) != 0 {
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
        if usages.is_empty() {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a secret key.",
            ));
        }
        Promise::resolved(secret_key(Algorithm::Hmac(hash), key, extractable, usages))
    }

    /// Node.js's error for an export in a format the key's algorithm and type do not have.
    fn unexportable(key: &KeyData, format: &str) -> Error {
        let kind = match key.kind {
            Kind::Secret => "secret",
            Kind::Public => "public",
            Kind::Private => "private",
        };
        dom_exception(
            "NotSupportedError",
            &::std::format!("Unable to export {} {kind} key using {format} format", key.algorithm.name()),
        )
    }

    /// The checks every export makes first: an extractable key that is not a KDF key.
    fn exportable(key: &KeyData, kdf: &str) -> Result<(), Error> {
        if !key.extractable {
            return Err(dom_exception("InvalidAccessException", "key is not extractable"));
        }
        if matches!(key.algorithm, Algorithm::Pbkdf2 | Algorithm::Hkdf) {
            let message = if kdf.is_empty() {
                "Unable to export a KDF key".into()
            } else {
                ::std::format!("{} key export is not supported", key.algorithm.name())
            };
            return Err(dom_exception("NotSupportedError", &message));
        }
        Ok(())
    }

    /// `crypto.subtle.exportKey('raw', key)`: a secret key's bytes, or an EC (uncompressed),
    /// Ed25519 or X25519 public key.
    pub fn export_key_raw(_: Subtle, key: CryptoKey) -> Promise<Vec<u8>> {
        if let Err(error) = exportable(&key.0, "") {
            return Promise::rejected(error);
        }
        match raw_export(&key.0) {
            Ok(bytes) => host_ready(Ok(bytes)),
            Err(error) => Promise::rejected(error),
        }
    }

    fn raw_export(key: &KeyData) -> Result<Vec<u8>, Error> {
        match (key.kind, key.algorithm) {
            (Kind::Secret, _) => Ok(key.secret.clone()),
            (Kind::Public, Algorithm::Ecdsa(_) | Algorithm::Ecdh(_) | Algorithm::Ed25519 | Algorithm::X25519) => {
                Ok(key.public.clone())
            }
            _ => Err(unexportable(key, "raw")),
        }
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
        encrypt: bool,
        iv: &[u8],
        data: &[u8],
    ) -> Result<impl FnOnce() -> Result<Vec<u8>, Error>, Promise<Vec<u8>>> {
        if iv.len() != 16 {
            return Err(Promise::rejected(dom_exception(
                "OperationError",
                "algorithm.iv must contain exactly 16 bytes",
            )));
        }
        if key.0.algorithm != Algorithm::AesCbc || !key.0.allows(usage) {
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
                    if encrypt {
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
        match aes_cbc(key, ENCRYPT, true, iv, data) {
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
        match aes_cbc(key, DECRYPT, false, iv, data) {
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
            Hash::Sha3_256 => run!(::sha3::Sha3_256),
            Hash::Sha3_384 => run!(::sha3::Sha3_384),
            Hash::Sha3_512 => run!(::sha3::Sha3_512),
        }
    }

    fn hmac_key(key: &CryptoKey, usage: u32, verb: &str) -> Result<Hash, Error> {
        match key.0.algorithm {
            Algorithm::Hmac(hash) if key.0.allows(usage) => Ok(hash),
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
        if key.0.algorithm != Algorithm::AesCtr || !key.0.allows(usage) {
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
        aes_gcm(key, ENCRYPT, true, iv, aad, tag_length, data)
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
        aes_gcm(key, DECRYPT, false, iv, aad, tag_length, data)
    }

    /// AES-GCM for a key that allows `usage` (`encrypt`/`decrypt`, or `wrapKey`/`unwrapKey`).
    fn aes_gcm(
        key: CryptoKey,
        usage: u32,
        encrypt: bool,
        iv: &[u8],
        aad: &[u8],
        tag_length: f64,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        let tag_bytes = match check_gcm_tag_len(tag_length) {
            Ok(n) => n,
            Err(e) => return Promise::rejected(e),
        };
        if iv.is_empty() {
            return Promise::rejected(operation_failed());
        }
        if key.0.algorithm != Algorithm::AesGcm || !key.0.allows(usage) {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        let h = u128::from_be_bytes(aes_encrypt_block(&key.0.secret, [0u8; 16]));
        let j0 = gcm_j0(h, iv);
        if encrypt {
            let mut cb = j0;
            inc32(&mut cb);
            let mut ct = gctr(&key.0.secret, cb, data);
            let s = ghash(h, aad, &ct);
            let full_tag = gctr(&key.0.secret, j0, &s);
            ct.extend_from_slice(&full_tag[..tag_bytes]);
            return host_ready(Ok(ct));
        }
        if data.len() < tag_bytes {
            return host_ready(Err(operation_failed()));
        }
        let (ct, tag) = data.split_at(data.len() - tag_bytes);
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

    /// AES-KW (RFC 3394) for a key that allows `usage` (`wrapKey` or `unwrapKey`).
    fn aes_kw(key: CryptoKey, usage: u32, wrap: bool, data: &[u8]) -> Promise<Vec<u8>> {
        if key.0.algorithm != Algorithm::AesKw || !key.0.allows(usage) {
            return rejected_later(dom_exception(
                "InvalidAccessError",
                "The requested operation is not valid for the provided key",
            ));
        }
        host_ready(if wrap {
            aes_kw_wrap_bytes(&key.0.secret, data)
        } else {
            aes_kw_unwrap_bytes(&key.0.secret, data)
        })
    }

    fn aes_alg_from_kind(kind: f64) -> Algorithm {
        match kind as u32 {
            1 => Algorithm::AesCtr,
            2 => Algorithm::AesGcm,
            3 => Algorithm::AesKw,
            _ => Algorithm::AesCbc,
        }
    }

    /// The symmetric ciphers of `wrapKey` and `unwrapKey`: `kind` is AES-CBC (0), AES-CTR (1),
    /// AES-GCM (2) or AES-KW (3); `iv` is the IV or counter, `number` the counter length or
    /// tag length and `extra` the additional data.
    #[allow(clippy::too_many_arguments)]
    fn wrap_cipher(
        kind: f64,
        wrap: bool,
        key: CryptoKey,
        iv: &[u8],
        number: f64,
        extra: &[u8],
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        let usage = if wrap { WRAP_KEY } else { UNWRAP_KEY };
        match kind as u32 {
            0 => match aes_cbc(key, usage, wrap, iv, data) {
                Ok(run) => host_ready(run()),
                Err(rejected) => rejected,
            },
            1 => aes_ctr_run(key, usage, iv, number, data),
            2 => aes_gcm(key, usage, wrap, iv, extra, number, data),
            _ => aes_kw(key, usage, wrap, data),
        }
    }

    /// The bytes `exportKey('raw', key)` gives, as `wrapKey` exports them first.
    fn raw_export_checked(key: &KeyData) -> Result<Vec<u8>, Error> {
        exportable(key, "")?;
        raw_export(key)
    }

    /// `wrapKey` with an algorithm Node.js neither wraps nor encrypts with (HMAC, ECDSA, ...):
    /// rejected at once, before the key is exported.
    pub fn wrap_key_unrecognized(_: Subtle, _: CryptoKey, _: CryptoKey) -> Promise<Vec<u8>> {
        Promise::rejected(unrecognized())
    }

    /// `unwrapKey` with an algorithm Node.js neither unwraps nor decrypts with: rejected at
    /// once, before anything is decrypted or imported.
    pub fn unwrap_key_unrecognized(_: Subtle, _: &[u8], _: CryptoKey, _: bool) -> Promise<CryptoKey> {
        Promise::rejected(unrecognized())
    }

    /// `crypto.subtle.wrapKey('raw', key, wrappingKey, algorithm)` with an AES algorithm (see
    /// `wrap_cipher`).
    #[allow(clippy::too_many_arguments)]
    pub fn wrap_key_raw(
        _: Subtle,
        key: CryptoKey,
        wrapping_key: CryptoKey,
        kind: f64,
        iv: &[u8],
        number: f64,
        extra: &[u8],
    ) -> Promise<Vec<u8>> {
        match raw_export_checked(&key.0) {
            Ok(raw) => {
                let (iv, extra) = (iv.to_vec(), extra.to_vec());
                after_export(move || wrap_cipher(kind, true, wrapping_key, &iv, number, &extra, &raw))
            }
            Err(error) => rejected_later(error),
        }
    }

    /// The encryption `wrapKey` starts once its export has finished: one job later, and its
    /// promise adopted as an async function's result is (errors reject three jobs after the
    /// call, as Node.js's do).
    fn after_export(cipher: impl FnOnce() -> Promise<Vec<u8>> + Send + 'static) -> Promise<Vec<u8>> {
        Promise::resolved(()).then_promise(move |()| Ok(cipher()), Err)
    }

    /// Imports the raw bytes of a secret key as `importKey('raw', bytes, algorithm, ...)` does:
    /// `target` numbers the algorithm as `import_key_jwk` does (AES-CBC 7, AES-CTR 8, AES-GCM
    /// 9, AES-KW 10, HMAC 11, PBKDF2 12, HKDF 13); `param` is HMAC's hash.
    fn import_secret_raw(
        subtle: Subtle,
        target: f64,
        raw: &[u8],
        param: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        match target as u32 {
            11 => import_hmac(subtle, raw, param, extractable, usages),
            12 => import_pbkdf2(subtle, raw, extractable, usages),
            13 => import_hkdf(subtle, raw, extractable, usages),
            _ => import_aes(aes_alg_from_kind(target - 7.0), raw, extractable, usages),
        }
    }

    /// `crypto.subtle.unwrapKey('raw', wrapped, unwrappingKey, algorithm, target, extractable,
    /// usages)` with an AES algorithm (see `wrap_cipher`) and a secret key's algorithm (see
    /// `import_secret_raw`).
    #[allow(clippy::too_many_arguments)]
    pub fn unwrap_key_raw(
        subtle: Subtle,
        wrapped: &[u8],
        unwrapping_key: CryptoKey,
        kind: f64,
        iv: &[u8],
        number: f64,
        extra: &[u8],
        target: f64,
        param: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let param = param.to_vec();
        let usages = usages.to_vec();
        wrap_cipher(kind, false, unwrapping_key, iv, number, extra, wrapped).then_promise(
            move |raw| Ok(import_secret_raw(subtle, target, &raw, &param, extractable, &usages)),
            Err,
        )
    }

    fn hash_len(hash: Hash) -> usize {
        match hash {
            Hash::Sha1 => 20,
            Hash::Sha256 | Hash::Sha3_256 => 32,
            Hash::Sha384 | Hash::Sha3_384 => 48,
            Hash::Sha512 | Hash::Sha3_512 => 64,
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
        if key.0.algorithm != Algorithm::Pbkdf2 || !key.0.allows(DERIVE_BITS) {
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
        if key.0.algorithm != Algorithm::Hkdf || !key.0.allows(DERIVE_BITS) {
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
        usages: &[u8],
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
        if key.0.algorithm != Algorithm::Pbkdf2 || !key.0.allows(DERIVE_KEY) {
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
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hash) else {
            return Promise::rejected(unrecognized());
        };
        let out_len = match check_kdf_length(length) {
            Ok(n) if matches!(n, 16 | 24 | 32) => n,
            _ => return Promise::rejected(dom_exception("OperationError", "AES key length must be 128, 192, or 256 bits")),
        };
        if key.0.algorithm != Algorithm::Hkdf || !key.0.allows(DERIVE_KEY) {
            return rejected_later(dom_exception("InvalidAccessError", "The requested operation is not valid for the provided key"));
        }
        match hkdf_bytes(hash, &key.0.secret, salt, info, out_len) {
            Ok(derived) => import_aes(aes_alg_from_kind(alg_kind), &derived, extractable, usages),
            Err(e) => Promise::rejected(e),
        }
    }

    fn hmac_derived_byte_len(hash: Hash, length: f64) -> Result<usize, Error> {
        if length == 0.0 {
            hmac_default_bytes(hash)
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
        usages: &[u8],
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
        if key.0.algorithm != Algorithm::Pbkdf2 || !key.0.allows(DERIVE_KEY) {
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
        usages: &[u8],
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
        if key.0.algorithm != Algorithm::Hkdf || !key.0.allows(DERIVE_KEY) {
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
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let alg = aes_alg_from_kind(alg_kind);
        let allowed = if alg == Algorithm::AesKw {
            WRAP_KEY | UNWRAP_KEY
        } else {
            ENCRYPT | DECRYPT | WRAP_KEY | UNWRAP_KEY
        };
        if usage_bits(usages) & !allowed != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for an AES key",
            ));
        }
        if usages.is_empty() {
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
        host_ready(Ok(secret_key(alg, &secret, extractable, &distinct_usages(usages))))
    }

    /// `crypto.subtle.generateKey({ name: 'HMAC', hash, length? }, extractable, usages)`.
    pub fn generate_hmac_key(
        _: Subtle,
        hash: &[u16],
        length: f64,
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let hash = match hash_param(hash, "HmacKeyGenParams") {
            Ok(hash) => hash,
            Err(error) => return Promise::rejected(error),
        };
        // Node.js reads the default length (the block size) before it checks the usages.
        let default_bytes = if length == 0.0 { Some(hmac_default_bytes(hash)) } else { None };
        if let Some(Err(error)) = default_bytes {
            return Promise::rejected(error);
        }
        if usage_bits(usages) & !(SIGN | VERIFY) != 0 {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Unsupported key usage for HMAC key",
            ));
        }
        if usages.is_empty() {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when creating a key.",
            ));
        }
        let byte_len = if let Some(Ok(bytes)) = default_bytes {
            bytes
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
        let bits = if length == 0.0 { byte_len as u32 * 8 } else { length as u32 };
        host_ready(Ok(sized_secret_key(Algorithm::Hmac(hash), &secret, bits, extractable, &distinct_usages(usages))))
    }
    // @end-helper

    // @helper host_subtle_asym
    /// The random source of key generation, signatures and padding: the operating system's
    /// (`getrandom`), through the RustCrypto random-number traits.
    struct OsRandom;

    impl ::rand_core::RngCore for OsRandom {
        fn next_u32(&mut self) -> u32 {
            let mut bytes = [0; 4];
            self.fill_bytes(&mut bytes);
            u32::from_le_bytes(bytes)
        }

        fn next_u64(&mut self) -> u64 {
            let mut bytes = [0; 8];
            self.fill_bytes(&mut bytes);
            u64::from_le_bytes(bytes)
        }

        fn fill_bytes(&mut self, dest: &mut [u8]) {
            random_fill(dest);
        }

        fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), ::rand_core::Error> {
            random_fill(dest);
            Ok(())
        }
    }

    impl ::rand_core::CryptoRng for OsRandom {}

    /// Random bytes from the operating system, or on `wasm32` from the JavaScript host's
    /// `crypto.getRandomValues`.
    fn random_fill(bytes: &mut [u8]) {
        #[cfg(not(target_arch = "wasm32"))]
        ::getrandom::fill(bytes).expect("the operating system provides random bytes");
        #[cfg(target_arch = "wasm32")]
        asym_random_host::fill(bytes);
    }

    #[cfg(target_arch = "wasm32")]
    mod asym_random_host {
        use ::wasm_bindgen::prelude::*;

        #[wasm_bindgen]
        unsafe extern "C" {
            #[wasm_bindgen(js_namespace = crypto, js_name = getRandomValues)]
            fn __tsr_get_random_values(bytes: &mut [u8]);
        }

        /// One `getRandomValues` call fills at most 65,536 bytes.
        pub(super) fn fill(bytes: &mut [u8]) {
            for chunk in bytes.chunks_mut(65_536) {
                __tsr_get_random_values(chunk);
            }
        }
    }

    /// The result of `generateKey` for an asymmetric algorithm.
    #[derive(Clone, Debug, PartialEq)]
    pub struct CryptoKeyPair {
        public: CryptoKey,
        private: CryptoKey,
    }

    pub fn pair_public_key(pair: CryptoKeyPair) -> CryptoKey {
        pair.public
    }

    pub fn pair_private_key(pair: CryptoKeyPair) -> CryptoKey {
        pair.private
    }

    /// Asymmetric algorithms by the number the compiler passes: ECDSA (0) and ECDH (1) with a
    /// named curve, Ed25519 (2), X25519 (3), and RSA-OAEP (4), RSA-PSS (5) and
    /// RSASSA-PKCS1-v1_5 (6) with a hash.
    fn asymmetric_named(kind: f64, param: &[u16], context: &str) -> Result<Algorithm, Error> {
        let curve = || {
            curve_named(param).ok_or_else(|| dom_exception("NotSupportedError", "Unrecognized namedCurve"))
        };
        let hash = || hash_param(param, context);
        Ok(match kind as u32 {
            0 => Algorithm::Ecdsa(curve()?),
            1 => Algorithm::Ecdh(curve()?),
            2 => Algorithm::Ed25519,
            3 => Algorithm::X25519,
            4 => Algorithm::RsaOaep(hash()?),
            5 => Algorithm::RsaPss(hash()?),
            _ => Algorithm::RsaPkcs1(hash()?),
        })
    }

    fn is_rsa(algorithm: Algorithm) -> bool {
        matches!(algorithm, Algorithm::RsaOaep(_) | Algorithm::RsaPss(_) | Algorithm::RsaPkcs1(_))
    }

    /// The usages a public and a private key of an algorithm can have, in Node.js's order.
    fn asymmetric_usages(algorithm: Algorithm) -> (&'static [u32], &'static [u32]) {
        match algorithm {
            Algorithm::Ecdh(_) | Algorithm::X25519 => (&[], &[DERIVE_KEY, DERIVE_BITS]),
            Algorithm::RsaOaep(_) => (&[ENCRYPT, WRAP_KEY], &[DECRYPT, UNWRAP_KEY]),
            _ => (&[VERIFY], &[SIGN]),
        }
    }

    fn bits_of(usages: &[u32]) -> u32 {
        usages.iter().fold(0, |bits, bit| bits | bit)
    }

    /// The usage check of an import: the usages a key of this type can have.
    fn check_import_usages(algorithm: Algorithm, public: bool, usages: &[u8]) -> Result<(), Error> {
        let (public_usages, private_usages) = asymmetric_usages(algorithm);
        let allowed = bits_of(if public { public_usages } else { private_usages });
        if usage_bits(usages) & !allowed != 0 {
            let article = if is_rsa(algorithm) { "an" } else { "a" };
            return Err(dom_exception(
                "SyntaxError",
                &::std::format!("Unsupported key usage for {article} {} key", algorithm.name()),
            ));
        }
        Ok(())
    }

    fn invalid_key_data() -> Error {
        dom_exception("DataError", "Invalid keyData")
    }

    fn invalid_key_type() -> Error {
        dom_exception("DataError", "Invalid key type")
    }

    /// The `Usages cannot be empty` check an import of a private key makes last.
    fn finish_import(key: KeyData) -> Promise<CryptoKey> {
        if key.kind == Kind::Private && key.usages.is_empty() {
            return Promise::rejected(dom_exception(
                "SyntaxError",
                "Usages cannot be empty when importing a private key.",
            ));
        }
        Promise::resolved(CryptoKey(Arc::new(key)))
    }

    macro_rules! with_curve {
        ($curve:expr, $c:ident => $body:expr) => {
            match $curve {
                Curve::P256 => {
                    use ::p256 as $c;
                    $body
                }
                Curve::P384 => {
                    use ::p384 as $c;
                    $body
                }
                Curve::P521 => {
                    use ::p521 as $c;
                    $body
                }
            }
        };
    }

    fn oid(text: &str) -> ::spki::ObjectIdentifier {
        ::spki::ObjectIdentifier::new_unwrap(text)
    }

    fn curve_oid(curve: Curve) -> ::spki::ObjectIdentifier {
        oid(match curve {
            Curve::P256 => "1.2.840.10045.3.1.7",
            Curve::P384 => "1.3.132.0.34",
            Curve::P521 => "1.3.132.0.35",
        })
    }

    const EC_OID: &str = "1.2.840.10045.2.1";
    const RSA_OID: &str = "1.2.840.113549.1.1.1";
    const ED25519_OID: &str = "1.3.101.112";
    const X25519_OID: &str = "1.3.101.110";
    /// Other key types Node.js reads in SPKI and PKCS #8 (X448, Ed448, RSA-PSS, DSA, DH): an
    /// import as another algorithm fails with `Invalid key type` rather than `Invalid keyData`.
    const OTHER_KEY_OIDS: [&str; 5] = [
        "1.3.101.111",
        "1.3.101.113",
        "1.2.840.113549.1.1.10",
        "1.2.840.10040.4.1",
        "1.2.840.113549.1.3.1",
    ];

    fn known_oid(found: ::spki::ObjectIdentifier) -> bool {
        [EC_OID, RSA_OID, ED25519_OID, X25519_OID]
            .iter()
            .chain(OTHER_KEY_OIDS.iter())
            .any(|known| found == oid(known))
    }

    fn oid_of(algorithm: Algorithm) -> ::spki::ObjectIdentifier {
        oid(match algorithm {
            Algorithm::Ecdsa(_) | Algorithm::Ecdh(_) => EC_OID,
            Algorithm::Ed25519 => ED25519_OID,
            Algorithm::X25519 => X25519_OID,
            _ => RSA_OID,
        })
    }

    /// An EC public key from SEC1 bytes (compressed or not), as its uncompressed form.
    fn ec_point(curve: Curve, bytes: &[u8]) -> Option<Vec<u8>> {
        with_curve!(curve, c => {
            use c::elliptic_curve::sec1::ToEncodedPoint;
            c::PublicKey::from_sec1_bytes(bytes)
                .ok()
                .map(|key| key.to_encoded_point(false).as_bytes().to_vec())
        })
    }

    /// An EC private scalar (as the curve's field size) and its public point.
    fn ec_private(curve: Curve, scalar: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
        with_curve!(curve, c => {
            use c::elliptic_curve::sec1::ToEncodedPoint;
            let key = c::SecretKey::from_slice(scalar).ok()?;
            Some((key.to_bytes().to_vec(), key.public_key().to_encoded_point(false).as_bytes().to_vec()))
        })
    }

    fn field_size(curve: Curve) -> usize {
        match curve {
            Curve::P256 => 32,
            Curve::P384 => 48,
            Curve::P521 => 66,
        }
    }

    fn okp_public(algorithm: Algorithm, private: &[u8; 32]) -> Vec<u8> {
        if algorithm == Algorithm::Ed25519 {
            ::ed25519_dalek::SigningKey::from_bytes(private).verifying_key().to_bytes().to_vec()
        } else {
            ::x25519_dalek::PublicKey::from(&::x25519_dalek::StaticSecret::from(*private))
                .to_bytes()
                .to_vec()
        }
    }

    fn strip_zeros(bytes: &[u8]) -> &[u8] {
        &bytes[bytes.iter().take_while(|byte| **byte == 0).count()..]
    }

    fn big(bytes: &[u8]) -> ::rsa::BigUint {
        ::rsa::BigUint::from_bytes_be(bytes)
    }

    /// The `rsa` crate's private key of a key's integers (validated, with its CRT values).
    fn rsa_private(parts: &[Vec<u8>]) -> Option<::rsa::RsaPrivateKey> {
        let [n, e, d, p, q] = parts else { return None };
        ::rsa::RsaPrivateKey::from_components(big(n), big(e), big(d), ::std::vec![big(p), big(q)]).ok()
    }

    fn rsa_public(parts: &[Vec<u8>]) -> ::rsa::RsaPublicKey {
        ::rsa::RsaPublicKey::new_unchecked(big(&parts[0]), big(&parts[1]))
    }

    /// `crypto.subtle.importKey(format, keyData, algorithm, extractable, usages)` of an
    /// asymmetric algorithm, for the formats `raw` (0: public EC, Ed25519 and X25519 keys),
    /// `spki` (1) and `pkcs8` (2).
    #[allow(clippy::too_many_arguments)]
    pub fn import_asymmetric(
        _: Subtle,
        format: f64,
        data: &[u8],
        kind: f64,
        param: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let algorithm = match asymmetric_named(kind, param, "RsaHashedImportParams") {
            Ok(algorithm) => algorithm,
            Err(error) => return Promise::rejected(error),
        };
        match import_der(format as u32, data, algorithm, extractable, usages) {
            Ok(key) => finish_import(key),
            Err(error) => Promise::rejected(error),
        }
    }

    fn import_der(
        format: u32,
        data: &[u8],
        algorithm: Algorithm,
        extractable: bool,
        usages: &[u8],
    ) -> Result<KeyData, Error> {
        let public = format != 2;
        check_import_usages(algorithm, public, usages)?;
        let kind = if public { Kind::Public } else { Kind::Private };
        let mut key = new_key(algorithm, kind, extractable, usages);
        if format == 0 {
            if let Some(curve) = algorithm.curve() {
                key.public = ec_point(curve, data).ok_or_else(invalid_key_data)?;
            } else {
                if data.len() != 32 {
                    return Err(dom_exception(
                        "DataError",
                        &::std::format!("{} raw keys must be exactly 32-bytes", algorithm.name()),
                    ));
                }
                key.public = data.to_vec();
            }
            return Ok(key);
        }
        use ::spki::der::Decode;
        let (found, parameters, body) = if public {
            let info = ::spki::SubjectPublicKeyInfoRef::from_der(data).map_err(|_| invalid_key_data())?;
            let body = info.subject_public_key.as_bytes().ok_or_else(invalid_key_data)?;
            (info.algorithm.oid, info.algorithm.parameters_oid().ok(), body)
        } else {
            let info = ::pkcs8::PrivateKeyInfo::from_der(data).map_err(|_| invalid_key_data())?;
            (info.algorithm.oid, info.algorithm.parameters_oid().ok(), info.private_key)
        };
        if found != oid_of(algorithm) {
            return Err(if known_oid(found) { invalid_key_type() } else { invalid_key_data() });
        }
        match algorithm {
            Algorithm::Ecdsa(curve) | Algorithm::Ecdh(curve) => {
                if parameters != Some(curve_oid(curve)) {
                    return Err(if parameters.is_some() {
                        dom_exception("DataError", "Named curve mismatch")
                    } else {
                        invalid_key_data()
                    });
                }
                if public {
                    key.public = ec_point(curve, body).ok_or_else(invalid_key_data)?;
                } else {
                    let scalar = with_curve!(curve, c => {
                        use c::pkcs8::DecodePrivateKey;
                        c::SecretKey::from_pkcs8_der(data).map(|key| key.to_bytes().to_vec())
                    })
                    .map_err(|_| invalid_key_data())?;
                    let (secret, point) = ec_private(curve, &scalar).ok_or_else(invalid_key_data)?;
                    key.secret = secret;
                    key.public = point;
                }
            }
            Algorithm::Ed25519 | Algorithm::X25519 => {
                if public {
                    if body.len() != 32 {
                        return Err(invalid_key_data());
                    }
                    key.public = body.to_vec();
                } else {
                    let private = body
                        .strip_prefix(&[0x04, 0x20])
                        .and_then(|seed| <[u8; 32]>::try_from(seed).ok())
                        .ok_or_else(invalid_key_data)?;
                    key.public = okp_public(algorithm, &private);
                    key.secret = private.to_vec();
                }
            }
            _ => {
                if public {
                    let rsa = ::rsa::pkcs1::RsaPublicKey::from_der(body).map_err(|_| invalid_key_data())?;
                    key.rsa = ::std::vec![
                        rsa.modulus.as_bytes().to_vec(),
                        rsa.public_exponent.as_bytes().to_vec(),
                    ];
                } else {
                    let rsa = ::rsa::pkcs1::RsaPrivateKey::from_der(body).map_err(|_| invalid_key_data())?;
                    key.rsa = ::std::vec![
                        rsa.modulus.as_bytes().to_vec(),
                        rsa.public_exponent.as_bytes().to_vec(),
                        rsa.private_exponent.as_bytes().to_vec(),
                        rsa.prime1.as_bytes().to_vec(),
                        rsa.prime2.as_bytes().to_vec(),
                    ];
                    rsa_private(&key.rsa).ok_or_else(invalid_key_data)?;
                }
            }
        }
        Ok(key)
    }

    /// The DER of an Ed25519 or X25519 key: `header` (whose byte at `oid_at` is the last of
    /// the algorithm's OID) and the key.
    fn okp_der(algorithm: Algorithm, header: &[u8], oid_at: usize, key: &[u8]) -> Vec<u8> {
        let mut der = header.to_vec();
        der[oid_at] = if algorithm == Algorithm::Ed25519 { 0x70 } else { 0x6e };
        der.extend_from_slice(key);
        der
    }

    /// `crypto.subtle.exportKey('spki', key)`.
    pub fn export_key_spki(_: Subtle, key: CryptoKey) -> Promise<Vec<u8>> {
        if let Err(error) = exportable(&key.0, "spki") {
            return Promise::rejected(error);
        }
        if key.0.kind != Kind::Public {
            return Promise::rejected(unexportable(&key.0, "spki"));
        }
        host_ready(Ok(spki_der(&key.0)))
    }

    fn spki_der(key: &KeyData) -> Vec<u8> {
        match key.algorithm {
            Algorithm::Ecdsa(curve) | Algorithm::Ecdh(curve) => with_curve!(curve, c => {
                use c::pkcs8::EncodePublicKey;
                c::PublicKey::from_sec1_bytes(&key.public)
                    .expect("a valid point")
                    .to_public_key_der()
                    .expect("an encodable key")
                    .into_vec()
            }),
            Algorithm::Ed25519 | Algorithm::X25519 => okp_der(
                key.algorithm,
                &[0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x00, 0x03, 0x21, 0x00],
                8,
                &key.public,
            ),
            _ => {
                use ::rsa::pkcs8::EncodePublicKey;
                rsa_public(&key.rsa).to_public_key_der().expect("an encodable key").into_vec()
            }
        }
    }

    /// `crypto.subtle.exportKey('pkcs8', key)`.
    pub fn export_key_pkcs8(_: Subtle, key: CryptoKey) -> Promise<Vec<u8>> {
        if let Err(error) = exportable(&key.0, "pkcs8") {
            return Promise::rejected(error);
        }
        if key.0.kind != Kind::Private {
            return Promise::rejected(unexportable(&key.0, "pkcs8"));
        }
        host_ready(Ok(pkcs8_der(&key.0)))
    }

    fn pkcs8_der(key: &KeyData) -> Vec<u8> {
        match key.algorithm {
            Algorithm::Ecdsa(curve) | Algorithm::Ecdh(curve) => with_curve!(curve, c => {
                use c::pkcs8::EncodePrivateKey;
                c::SecretKey::from_slice(&key.secret)
                    .expect("a valid scalar")
                    .to_pkcs8_der()
                    .expect("an encodable key")
                    .as_bytes()
                    .to_vec()
            }),
            Algorithm::Ed25519 | Algorithm::X25519 => okp_der(
                key.algorithm,
                &[0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x00, 0x04, 0x22, 0x04, 0x20],
                11,
                &key.secret,
            ),
            _ => {
                use ::rsa::pkcs8::EncodePrivateKey;
                rsa_private(&key.rsa)
                    .expect("a valid key")
                    .to_pkcs8_der()
                    .expect("an encodable key")
                    .as_bytes()
                    .to_vec()
            }
        }
    }

    fn key_pair(
        algorithm: Algorithm,
        extractable: bool,
        usages: &[u8],
        public: KeyData,
        private: KeyData,
    ) -> Result<CryptoKeyPair, Error> {
        let (public_usages, private_usages) = asymmetric_usages(algorithm);
        let private_usages = usages_among(usages, private_usages);
        if private_usages.is_empty() {
            return Err(dom_exception("SyntaxError", "Usages cannot be empty when creating a key."));
        }
        Ok(CryptoKeyPair {
            public: CryptoKey(Arc::new(KeyData {
                extractable: true,
                usages: usages_among(usages, public_usages),
                ..public
            })),
            private: CryptoKey(Arc::new(KeyData {
                extractable,
                usages: private_usages,
                ..private
            })),
        })
    }

    /// The usage check `generateKey` makes before generating.
    fn check_generate_usages(algorithm: Algorithm, usages: &[u8]) -> Result<(), Error> {
        let (public_usages, private_usages) = asymmetric_usages(algorithm);
        if usage_bits(usages) & !(bits_of(public_usages) | bits_of(private_usages)) != 0 {
            let (article, name) = if is_rsa(algorithm) { ("a", "RSA") } else { ("an", algorithm.name()) };
            return Err(dom_exception(
                "SyntaxError",
                &::std::format!("Unsupported key usage for {article} {name} key"),
            ));
        }
        Ok(())
    }

    /// `crypto.subtle.generateKey({ name: 'ECDSA' | 'ECDH', namedCurve } | { name: 'Ed25519' |
    /// 'X25519' }, extractable, usages)`.
    pub fn generate_key_pair(
        _: Subtle,
        kind: f64,
        param: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKeyPair> {
        let algorithm = match asymmetric_named(kind, param, "") {
            Ok(algorithm) => algorithm,
            Err(error) => return Promise::rejected(error),
        };
        if let Err(error) = check_generate_usages(algorithm, usages) {
            return Promise::rejected(error);
        }
        let mut public = new_key(algorithm, Kind::Public, true, &[]);
        let mut private = new_key(algorithm, Kind::Private, extractable, &[]);
        if let Some(curve) = algorithm.curve() {
            let (secret, point) = with_curve!(curve, c => {
                use c::elliptic_curve::sec1::ToEncodedPoint;
                let key = c::SecretKey::random(&mut OsRandom);
                (key.to_bytes().to_vec(), key.public_key().to_encoded_point(false).as_bytes().to_vec())
            });
            private.secret = secret;
            private.public = point.clone();
            public.public = point;
        } else {
            let mut seed = [0_u8; 32];
            random_fill(&mut seed);
            let point = okp_public(algorithm, &seed);
            private.secret = seed.to_vec();
            private.public = point.clone();
            public.public = point;
        }
        host_ready(key_pair(algorithm, extractable, usages, public, private))
    }

    fn outside_range(member: &str, dictionary: &str) -> Error {
        Error::new(
            "TypeError",
            ::std::format!(
                "Failed to normalize algorithm: '{member}' of '{dictionary}' (passed algorithm) is outside the expected range of 0 to 4294967295."
            )
            .encode_utf16()
            .collect(),
        )
    }

    /// WebIDL's `[EnforceRange] unsigned long`.
    fn unsigned_long(value: f64, member: &str, dictionary: &str) -> Result<usize, Error> {
        if !value.is_finite() || !(0.0..4_294_967_296.0).contains(&value.trunc()) {
            return Err(outside_range(member, dictionary));
        }
        Ok(value.trunc() as usize)
    }

    /// `crypto.subtle.generateKey({ name: 'RSA-OAEP' | 'RSA-PSS' | 'RSASSA-PKCS1-v1_5',
    /// modulusLength, publicExponent, hash }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn generate_rsa_key_pair(
        _: Subtle,
        kind: f64,
        modulus_length: f64,
        public_exponent: &[u8],
        hash: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKeyPair> {
        let bits = match unsigned_long(modulus_length, "modulusLength", "RsaHashedKeyGenParams") {
            Ok(bits) => bits,
            Err(error) => return Promise::rejected(error),
        };
        let algorithm = match asymmetric_named(kind, hash, "RsaHashedKeyGenParams") {
            Ok(algorithm) => algorithm,
            Err(error) => return Promise::rejected(error),
        };
        if strip_zeros(public_exponent).len() > 4 {
            return Promise::rejected(dom_exception(
                "OperationError",
                "The publicExponent must be equivalent to an unsigned 32-bit value",
            ));
        }
        if let Err(error) = check_generate_usages(algorithm, usages) {
            return Promise::rejected(error);
        }
        let exponent = big(public_exponent);
        let odd = public_exponent.last().is_some_and(|low| low % 2 == 1);
        let generated = if bits < 512 || !odd || exponent < big(&[3]) {
            None
        } else {
            ::rsa::RsaPrivateKey::new_with_exp(&mut OsRandom, bits, &exponent).ok()
        };
        let Some(generated) = generated else {
            return host_ready(Err(operation_failed()));
        };
        use ::rsa::traits::{PrivateKeyParts, PublicKeyParts};
        let n = generated.n().to_bytes_be();
        let primes = generated.primes();
        let mut public = new_key(algorithm, Kind::Public, true, &[]);
        public.rsa = ::std::vec![n.clone(), public_exponent.to_vec()];
        let mut private = new_key(algorithm, Kind::Private, extractable, &[]);
        private.rsa = ::std::vec![
            n,
            public_exponent.to_vec(),
            generated.d().to_bytes_be(),
            primes[0].to_bytes_be(),
            primes[1].to_bytes_be(),
        ];
        host_ready(key_pair(algorithm, extractable, usages, public, private))
    }

    fn unable_to(verb: &str) -> Error {
        dom_exception("InvalidAccessError", &::std::format!("Unable to use this key to {verb}"))
    }

    /// The hash an ECDSA signature uses, left-padded to the curve's field size when shorter:
    /// its value as an integer, which ECDSA uses whole when it is shorter than the order.
    fn ecdsa_prehash(curve: Curve, hash: Hash, data: &[u8]) -> Vec<u8> {
        left_pad(hash_bytes(hash, data), field_size(curve))
    }

    /// The parameters of a signature algorithm by the number the compiler passes: ECDSA (0)
    /// takes a hash, RSA-PSS (5) a salt length; Ed25519 (2) and RSASSA-PKCS1-v1_5 (6) none.
    fn sign_params(kind: f64, hash: &[u16], salt: f64) -> Result<(Option<Hash>, usize), Error> {
        match kind as u32 {
            0 => Ok((Some(hash_param(hash, "EcdsaParams")?), 0)),
            5 => Ok((None, unsigned_long(salt, "saltLength", "RsaPssParams")?)),
            _ => Ok((None, 0)),
        }
    }

    fn same_signature_algorithm(kind: f64, algorithm: Algorithm) -> bool {
        matches!(
            (kind as u32, algorithm),
            (0, Algorithm::Ecdsa(_)) | (2, Algorithm::Ed25519) | (5, Algorithm::RsaPss(_)) | (6, Algorithm::RsaPkcs1(_))
        )
    }

    /// `crypto.subtle.sign(algorithm, key, data)` with ECDSA, Ed25519, RSA-PSS or
    /// RSASSA-PKCS1-v1_5. ECDSA and RSA-PSS signatures are randomized, as Node.js's are.
    pub fn sign_asymmetric(
        _: Subtle,
        kind: f64,
        hash: &[u16],
        salt: f64,
        key: CryptoKey,
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        let (hash, salt) = match sign_params(kind, hash, salt) {
            Ok(params) => params,
            Err(error) => return Promise::rejected(error),
        };
        let key = key.0;
        if key.kind != Kind::Private || !key.allows(SIGN) || !same_signature_algorithm(kind, key.algorithm) {
            return rejected_later(unable_to("sign"));
        }
        let result = match (key.algorithm, hash) {
            (Algorithm::Ecdsa(curve), Some(hash)) => {
                let prehash = ecdsa_prehash(curve, hash, data);
                with_curve!(curve, c => {
                    use c::ecdsa::signature::hazmat::RandomizedPrehashSigner;
                    let signer = c::ecdsa::SigningKey::from_slice(&key.secret).expect("a valid scalar");
                    let signature: c::ecdsa::Signature = signer
                        .sign_prehash_with_rng(&mut OsRandom, &prehash)
                        .expect("a hash as long as the field");
                    Ok(signature.to_bytes().to_vec())
                })
            }
            (Algorithm::Ed25519, _) => {
                use ::ed25519_dalek::Signer;
                let secret: [u8; 32] = key.secret.as_slice().try_into().expect("a 32-byte key");
                Ok(::ed25519_dalek::SigningKey::from_bytes(&secret).sign(data).to_bytes().to_vec())
            }
            (Algorithm::RsaPss(hash), _) => rsa_pss_sign(&key.rsa, hash, salt, data),
            (Algorithm::RsaPkcs1(hash), _) => rsa_pkcs1_sign(&key.rsa, hash, data),
            _ => Err(unable_to("sign")),
        };
        host_ready(result)
    }

    /// `crypto.subtle.verify(algorithm, key, signature, data)` with ECDSA, Ed25519, RSA-PSS or
    /// RSASSA-PKCS1-v1_5: false for a signature of another length or out of range.
    #[allow(clippy::too_many_arguments)]
    pub fn verify_asymmetric(
        _: Subtle,
        kind: f64,
        hash: &[u16],
        salt: f64,
        key: CryptoKey,
        signature: &[u8],
        data: &[u8],
    ) -> Promise<bool> {
        let (hash, salt) = match sign_params(kind, hash, salt) {
            Ok(params) => params,
            Err(error) => return Promise::rejected(error),
        };
        let key = key.0;
        if key.kind != Kind::Public || !key.allows(VERIFY) || !same_signature_algorithm(kind, key.algorithm) {
            return rejected_later(unable_to("verify"));
        }
        let valid = match (key.algorithm, hash) {
            (Algorithm::Ecdsa(curve), Some(hash)) => {
                let prehash = ecdsa_prehash(curve, hash, data);
                with_curve!(curve, c => {
                    use c::ecdsa::signature::hazmat::PrehashVerifier;
                    let verifier = c::ecdsa::VerifyingKey::from_sec1_bytes(&key.public).expect("a valid point");
                    c::ecdsa::Signature::from_slice(signature)
                        .is_ok_and(|signature| verifier.verify_prehash(&prehash, &signature).is_ok())
                })
            }
            (Algorithm::Ed25519, _) => {
                let public: [u8; 32] = key.public.as_slice().try_into().expect("a 32-byte key");
                match (::ed25519_dalek::VerifyingKey::from_bytes(&public), <[u8; 64]>::try_from(signature)) {
                    (Ok(verifier), Ok(signature)) => {
                        use ::ed25519_dalek::Verifier;
                        verifier.verify(data, &::ed25519_dalek::Signature::from_bytes(&signature)).is_ok()
                    }
                    _ => false,
                }
            }
            (Algorithm::RsaPss(hash), _) => rsa_pss_verify(&key.rsa, hash, salt, signature, data),
            (Algorithm::RsaPkcs1(hash), _) => rsa_pkcs1_verify(&key.rsa, hash, signature, data),
            _ => false,
        };
        host_ready(Ok(valid))
    }

    fn modulus_bytes(parts: &[Vec<u8>]) -> usize {
        strip_zeros(&parts[0]).len()
    }

    fn modulus_bits(parts: &[Vec<u8>]) -> usize {
        let n = strip_zeros(&parts[0]);
        n.first().map_or(0, |top| 8 * n.len() - top.leading_zeros() as usize)
    }

    fn left_pad(bytes: Vec<u8>, size: usize) -> Vec<u8> {
        if bytes.len() >= size {
            return bytes;
        }
        let mut padded = ::std::vec![0; size - bytes.len()];
        padded.extend_from_slice(&bytes);
        padded
    }

    /// RSASP1/RSADP: the private key operation (blinded), as the modulus's size.
    fn rsa_private_op(parts: &[Vec<u8>], input: &[u8]) -> Result<Vec<u8>, Error> {
        let key = rsa_private(parts).ok_or_else(operation_failed)?;
        use ::rsa::traits::PublicKeyParts;
        let input = big(input);
        if &input >= key.n() {
            return Err(operation_failed());
        }
        let output = ::rsa::hazmat::rsa_decrypt_and_check(&key, Some(&mut OsRandom), &input)
            .map_err(|_| operation_failed())?;
        Ok(left_pad(output.to_bytes_be(), modulus_bytes(parts)))
    }

    /// RSAVP1/RSAEP: the public key operation, as `size` bytes; `None` for an input that is
    /// not less than the modulus.
    fn rsa_public_op(parts: &[Vec<u8>], input: &[u8], size: usize) -> Option<Vec<u8>> {
        let key = rsa_public(parts);
        use ::rsa::traits::PublicKeyParts;
        let value = big(input);
        if &value >= key.n() {
            return None;
        }
        let output = ::rsa::hazmat::rsa_encrypt(&key, &value).ok()?.to_bytes_be();
        (output.len() <= size).then(|| left_pad(output, size))
    }

    fn digest_info(hash: Hash) -> &'static [u8] {
        match hash {
            Hash::Sha1 => &[0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14],
            Hash::Sha256 => &[
                0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00,
                0x04, 0x20,
            ],
            Hash::Sha384 => &[
                0x30, 0x41, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x02, 0x05, 0x00,
                0x04, 0x30,
            ],
            Hash::Sha512 => &[
                0x30, 0x51, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x03, 0x05, 0x00,
                0x04, 0x40,
            ],
            // id-sha3-256, -384 and -512 (2.16.840.1.101.3.4.2.8 to 10).
            Hash::Sha3_256 => &[
                0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x08, 0x05, 0x00,
                0x04, 0x20,
            ],
            Hash::Sha3_384 => &[
                0x30, 0x41, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x09, 0x05, 0x00,
                0x04, 0x30,
            ],
            Hash::Sha3_512 => &[
                0x30, 0x51, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x0a, 0x05, 0x00,
                0x04, 0x40,
            ],
        }
    }

    /// EMSA-PKCS1-v1_5 (RFC 8017 9.2).
    fn pkcs1_encoding(hash: Hash, data: &[u8], size: usize) -> Option<Vec<u8>> {
        let mut t = digest_info(hash).to_vec();
        t.extend_from_slice(&hash_bytes(hash, data));
        if size < t.len() + 11 {
            return None;
        }
        let mut em = ::std::vec![0x00, 0x01];
        em.resize(size - t.len() - 1, 0xff);
        em.push(0x00);
        em.extend_from_slice(&t);
        Some(em)
    }

    fn rsa_pkcs1_sign(parts: &[Vec<u8>], hash: Hash, data: &[u8]) -> Result<Vec<u8>, Error> {
        let em = pkcs1_encoding(hash, data, modulus_bytes(parts)).ok_or_else(operation_failed)?;
        rsa_private_op(parts, &em)
    }

    fn rsa_pkcs1_verify(parts: &[Vec<u8>], hash: Hash, signature: &[u8], data: &[u8]) -> bool {
        let size = modulus_bytes(parts);
        if signature.len() != size {
            return false;
        }
        match (rsa_public_op(parts, signature, size), pkcs1_encoding(hash, data, size)) {
            (Some(em), Some(expected)) => constant_time_eq(&em, &expected),
            _ => false,
        }
    }

    fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
        a.len() == b.len() && a.iter().zip(b).fold(0_u8, |difference, (x, y)| difference | (x ^ y)) == 0
    }

    /// MGF1 (RFC 8017 B.2.1).
    fn mgf1(hash: Hash, seed: &[u8], length: usize) -> Vec<u8> {
        let mut out = Vec::with_capacity(length + 64);
        let mut counter = 0_u32;
        while out.len() < length {
            let mut input = seed.to_vec();
            input.extend_from_slice(&counter.to_be_bytes());
            out.extend_from_slice(&hash_bytes(hash, &input));
            counter += 1;
        }
        out.truncate(length);
        out
    }

    /// RSASSA-PSS signing (RFC 8017 8.1.1, 9.1.1) with a random salt.
    fn rsa_pss_sign(parts: &[Vec<u8>], hash: Hash, salt_length: usize, data: &[u8]) -> Result<Vec<u8>, Error> {
        let em_bits = modulus_bits(parts) - 1;
        let em_len = em_bits.div_ceil(8);
        let h_len = hash_len(hash);
        if em_len < h_len + salt_length + 2 {
            return Err(operation_failed());
        }
        let mut salt = ::std::vec![0; salt_length];
        random_fill(&mut salt);
        let mut prefixed = ::std::vec![0_u8; 8];
        prefixed.extend_from_slice(&hash_bytes(hash, data));
        prefixed.extend_from_slice(&salt);
        let h = hash_bytes(hash, &prefixed);
        let mut db = ::std::vec![0_u8; em_len - salt_length - h_len - 2];
        db.push(0x01);
        db.extend_from_slice(&salt);
        for (byte, mask) in db.iter_mut().zip(mgf1(hash, &h, em_len - h_len - 1)) {
            *byte ^= mask;
        }
        db[0] &= 0xff >> (8 * em_len - em_bits);
        let mut em = db;
        em.extend_from_slice(&h);
        em.push(0xbc);
        rsa_private_op(parts, &em)
    }

    /// RSASSA-PSS verification (RFC 8017 8.1.2, 9.1.2) with the given salt length.
    fn rsa_pss_verify(parts: &[Vec<u8>], hash: Hash, salt_length: usize, signature: &[u8], data: &[u8]) -> bool {
        let size = modulus_bytes(parts);
        if signature.len() != size {
            return false;
        }
        let em_bits = modulus_bits(parts) - 1;
        let em_len = em_bits.div_ceil(8);
        let Some(m) = rsa_public_op(parts, signature, size) else {
            return false;
        };
        // The encoded message is `em_len` bytes: a longer integer is not one.
        if m[..size - em_len].iter().any(|byte| *byte != 0) {
            return false;
        }
        let em = &m[size - em_len..];
        let h_len = hash_len(hash);
        if em_len < h_len + salt_length + 2 || em[em_len - 1] != 0xbc {
            return false;
        }
        let (masked, h) = em[..em_len - 1].split_at(em_len - h_len - 1);
        let top_bits = 8 * em_len - em_bits;
        if top_bits > 0 && masked[0] >> (8 - top_bits) != 0 {
            return false;
        }
        let mut db: Vec<u8> = masked.iter().zip(mgf1(hash, h, masked.len())).map(|(a, b)| a ^ b).collect();
        db[0] &= 0xff >> top_bits;
        let zeros = em_len - h_len - salt_length - 2;
        if db[..zeros].iter().any(|byte| *byte != 0) || db[zeros] != 0x01 {
            return false;
        }
        let mut prefixed = ::std::vec![0_u8; 8];
        prefixed.extend_from_slice(&hash_bytes(hash, data));
        prefixed.extend_from_slice(&db[db.len() - salt_length..]);
        constant_time_eq(&hash_bytes(hash, &prefixed), h)
    }

    fn invalid_for_key() -> Error {
        dom_exception("InvalidAccessError", "The requested operation is not valid for the provided key")
    }

    /// `crypto.subtle.encrypt({ name: 'RSA-OAEP', label? }, key, data)`: RSAES-OAEP (RFC 8017
    /// 7.1.1) with the key's hash for the label and MGF1.
    pub fn encrypt_rsa_oaep(_: Subtle, label: &[u8], key: CryptoKey, data: &[u8]) -> Promise<Vec<u8>> {
        rsa_oaep_encrypt(ENCRYPT, label, key, data)
    }

    /// RSA-OAEP encryption with a public key that allows `usage` (`encrypt` or `wrapKey`).
    fn rsa_oaep_encrypt(usage: u32, label: &[u8], key: CryptoKey, data: &[u8]) -> Promise<Vec<u8>> {
        let key = key.0;
        match key.algorithm {
            Algorithm::RsaOaep(hash) if key.kind == Kind::Public && key.allows(usage) => {
                host_ready(oaep_encrypt(&key.rsa, hash, label, data))
            }
            _ => rejected_later(invalid_for_key()),
        }
    }

    fn oaep_encrypt(parts: &[Vec<u8>], hash: Hash, label: &[u8], data: &[u8]) -> Result<Vec<u8>, Error> {
        let k = modulus_bytes(parts);
        let h_len = hash_len(hash);
        if k < 2 * h_len + 2 || data.len() > k - 2 * h_len - 2 {
            return Err(operation_failed());
        }
        let mut db = hash_bytes(hash, label);
        db.resize(k - data.len() - h_len - 2, 0);
        db.push(0x01);
        db.extend_from_slice(data);
        let mut seed = ::std::vec![0; h_len];
        random_fill(&mut seed);
        for (byte, mask) in db.iter_mut().zip(mgf1(hash, &seed, k - h_len - 1)) {
            *byte ^= mask;
        }
        for (byte, mask) in seed.iter_mut().zip(mgf1(hash, &db, h_len)) {
            *byte ^= mask;
        }
        let mut em = ::std::vec![0x00];
        em.extend_from_slice(&seed);
        em.extend_from_slice(&db);
        rsa_public_op(parts, &em, k).ok_or_else(operation_failed)
    }

    /// `crypto.subtle.decrypt({ name: 'RSA-OAEP', label? }, key, data)`: any invalid
    /// ciphertext rejects with the same error, found without branching on the padding.
    pub fn decrypt_rsa_oaep(_: Subtle, label: &[u8], key: CryptoKey, data: &[u8]) -> Promise<Vec<u8>> {
        rsa_oaep_decrypt(DECRYPT, label, key, data)
    }

    /// RSA-OAEP decryption with a private key that allows `usage` (`decrypt` or `unwrapKey`).
    fn rsa_oaep_decrypt(usage: u32, label: &[u8], key: CryptoKey, data: &[u8]) -> Promise<Vec<u8>> {
        let key = key.0;
        match key.algorithm {
            Algorithm::RsaOaep(hash) if key.kind == Kind::Private && key.allows(usage) => {
                host_ready(oaep_decrypt(&key.rsa, hash, label, data))
            }
            _ => rejected_later(invalid_for_key()),
        }
    }

    fn oaep_decrypt(parts: &[Vec<u8>], hash: Hash, label: &[u8], data: &[u8]) -> Result<Vec<u8>, Error> {
        let k = modulus_bytes(parts);
        let h_len = hash_len(hash);
        if data.len() != k || k < 2 * h_len + 2 {
            return Err(operation_failed());
        }
        let em = rsa_private_op(parts, data)?;
        let (masked_seed, masked_db) = em[1..].split_at(h_len);
        let seed: Vec<u8> = masked_seed.iter().zip(mgf1(hash, masked_db, h_len)).map(|(a, b)| a ^ b).collect();
        let db: Vec<u8> = masked_db.iter().zip(mgf1(hash, &seed, k - h_len - 1)).map(|(a, b)| a ^ b).collect();
        let expected = hash_bytes(hash, label);
        let mut bad = em[0] | db[..h_len].iter().zip(&expected).fold(0, |d, (a, b)| d | (a ^ b));
        // The first 0x01 after the zero padding, found looking at every byte.
        let mut found = 0_u8;
        let mut separator = 0_usize;
        for (index, byte) in db.iter().enumerate().skip(h_len) {
            let one = u8::from(*byte == 0x01);
            let zero = u8::from(*byte == 0x00);
            separator |= usize::from(one & (found ^ 1)) * index;
            bad |= (found ^ 1) & (one ^ 1) & (zero ^ 1);
            found |= one;
        }
        bad |= found ^ 1;
        if bad != 0 {
            return Err(operation_failed());
        }
        Ok(db[separator + 1..].to_vec())
    }

    /// The shared secret of ECDH (`kind` 1) or X25519 (3): `Err` for the key errors Node.js
    /// rejects with first, else the secret or the derivation's error.
    fn agreement(
        public: &KeyData,
        base: &KeyData,
        kind: f64,
        usage: u32,
        usage_name: &str,
    ) -> Result<Result<Vec<u8>, Error>, Error> {
        let ecdh = kind as u32 == 1;
        if !base.allows(usage) {
            return Err(dom_exception(
                "InvalidAccessError",
                &::std::format!("baseKey does not have {usage_name} usage"),
            ));
        }
        if public.kind != Kind::Public {
            return Err(dom_exception("InvalidAccessError", "algorithm.public must be a public key"));
        }
        let algorithms_match = match (public.algorithm, base.algorithm) {
            (Algorithm::Ecdh(_), Algorithm::Ecdh(_)) => ecdh,
            (Algorithm::X25519, Algorithm::X25519) => !ecdh,
            _ => false,
        };
        if !algorithms_match {
            return Err(dom_exception("InvalidAccessError", "key algorithm mismatch"));
        }
        if public.algorithm != base.algorithm {
            return Err(dom_exception("InvalidAccessError", "Named curve mismatch"));
        }
        Ok(match base.algorithm {
            Algorithm::Ecdh(curve) => Ok(with_curve!(curve, c => {
                let secret = c::SecretKey::from_slice(&base.secret).expect("a valid scalar");
                let point = c::PublicKey::from_sec1_bytes(&public.public).expect("a valid point");
                c::ecdh::diffie_hellman(secret.to_nonzero_scalar(), point.as_affine())
                    .raw_secret_bytes()
                    .to_vec()
            })),
            _ => {
                let secret: [u8; 32] = base.secret.as_slice().try_into().expect("a 32-byte key");
                let point: [u8; 32] = public.public.as_slice().try_into().expect("a 32-byte key");
                let shared = ::x25519_dalek::StaticSecret::from(secret)
                    .diffie_hellman(&::x25519_dalek::PublicKey::from(point))
                    .to_bytes();
                if shared.iter().all(|byte| *byte == 0) {
                    Err(operation_failed())
                } else {
                    Ok(shared.to_vec())
                }
            }
        })
    }

    /// The first `bits` bits of a shared secret (all of it for a negative length, which stands
    /// for `null`), the rest of the last byte cleared.
    fn truncate_bits(mut secret: Vec<u8>, bits: f64) -> Result<Vec<u8>, Error> {
        if bits < 0.0 {
            return Ok(secret);
        }
        let bits = bits as usize;
        if bits > secret.len() * 8 {
            return Err(dom_exception("OperationError", "derived bit length is too small"));
        }
        secret.truncate(bits.div_ceil(8));
        if !bits.is_multiple_of(8) {
            let last = secret.len() - 1;
            secret[last] &= 0xff << (8 - bits % 8);
        }
        Ok(secret)
    }

    /// `crypto.subtle.deriveBits({ name: 'ECDH' | 'X25519', public }, baseKey, length)`.
    pub fn derive_bits_agreement(
        _: Subtle,
        kind: f64,
        public: CryptoKey,
        base: CryptoKey,
        length: f64,
    ) -> Promise<Vec<u8>> {
        match agreement(&public.0, &base.0, kind, DERIVE_BITS, "deriveBits") {
            Ok(secret) => host_ready(secret.and_then(|secret| truncate_bits(secret, length))),
            Err(error) => rejected_later(error),
        }
    }

    /// `crypto.subtle.deriveKey({ name: 'ECDH' | 'X25519', public }, baseKey, { name: 'AES-*',
    /// length }, extractable, usages)`.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_key_agreement_aes(
        _: Subtle,
        kind: f64,
        public: CryptoKey,
        base: CryptoKey,
        alg_kind: f64,
        length: f64,
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        if !matches!(length, 128.0 | 192.0 | 256.0) {
            return Promise::rejected(dom_exception(
                "OperationError",
                "AES key length must be 128, 192, or 256 bits",
            ));
        }
        match agreement(&public.0, &base.0, kind, DERIVE_KEY, "deriveKey") {
            Ok(Ok(secret)) => match truncate_bits(secret, length) {
                Ok(bits) => import_aes(aes_alg_from_kind(alg_kind), &bits, extractable, usages),
                Err(error) => host_ready(Err(error)),
            },
            Ok(Err(error)) => host_ready(Err(error)),
            Err(error) => rejected_later(error),
        }
    }

    /// `crypto.subtle.deriveKey({ name: 'ECDH' | 'X25519', public }, baseKey, { name: 'HMAC',
    /// hash, length? }, extractable, usages)`: a length of 0 stands for the hash's block size.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_key_agreement_hmac(
        subtle: Subtle,
        kind: f64,
        public: CryptoKey,
        base: CryptoKey,
        hmac_hash: &[u16],
        length: f64,
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let Some(hash) = hash_named(hmac_hash) else {
            return Promise::rejected(unrecognized());
        };
        let bits = if length == 0.0 {
            match hmac_default_bytes(hash) {
                Ok(bytes) => bytes as f64 * 8.0,
                Err(error) => return Promise::rejected(error),
            }
        } else {
            length
        };
        match agreement(&public.0, &base.0, kind, DERIVE_KEY, "deriveKey") {
            Ok(Ok(secret)) => match truncate_bits(secret, bits) {
                Ok(bytes) => import_hmac(subtle, &bytes, hmac_hash, extractable, usages),
                Err(error) => host_ready(Err(error)),
            },
            Ok(Err(error)) => host_ready(Err(error)),
            Err(error) => rejected_later(error),
        }
    }
    // @end-helper

    // @helper host_subtle_jwk
    use super::__tsr_dyn::Value as Json;

    fn units(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    fn base64url(bytes: &[u8]) -> Vec<u16> {
        const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let mut out = Vec::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let group = chunk.iter().enumerate().fold(0_u32, |group, (index, byte)| group | u32::from(*byte) << (16 - 8 * index));
            for index in 0..=chunk.len() {
                out.push(u16::from(ALPHABET[(group >> (18 - 6 * index) & 63) as usize]));
            }
        }
        out
    }

    /// A base64 or base64url string's bytes, read as Node.js's `Buffer` reads them: other
    /// characters are skipped and leftover bits dropped.
    fn from_base64(text: &[u16]) -> Vec<u8> {
        let mut out = Vec::new();
        let (mut group, mut bits) = (0_u32, 0_u32);
        for unit in text {
            let value = match *unit {
                0x41..=0x5a => unit - 0x41,
                0x61..=0x7a => unit - 0x61 + 26,
                0x30..=0x39 => unit - 0x30 + 52,
                0x2b | 0x2d => 62,
                0x2f | 0x5f => 63,
                0x3d => break,
                _ => continue,
            };
            group = group << 6 | u32::from(value);
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((group >> bits) as u8);
                group &= (1 << bits) - 1;
            }
        }
        out
    }

    fn json_text(text: &str) -> Json {
        Json::text(&units(text))
    }

    /// `crypto.subtle.exportKey('jwk', key)`: the JSON Web Key Node.js makes, its members in
    /// Node.js's order.
    pub fn export_key_jwk(_: Subtle, key: CryptoKey) -> Promise<Json> {
        if let Err(error) = exportable(&key.0, "jwk") {
            return Promise::rejected(error);
        }
        host_ready(Ok(jwk_value(&key.0)))
    }

    /// The JSON Web Key of a key.
    fn jwk_value(key: &KeyData) -> Json {
        let ops = key
            .usages
            .iter()
            .map(|code| json_text(USAGE_NAMES[usize::from(code - 1)]))
            .collect();
        let mut entries: Vec<(Vec<u16>, Json)> =
            ::std::vec![(units("key_ops"), Json::array(ops)), (units("ext"), Json::Bool(key.extractable))];
        let mut add = |name: &str, value: Json| entries.push((units(name), value));
        let bytes = |bytes: &[u8]| Json::text(&base64url(bytes));
        match key.algorithm {
            Algorithm::AesCbc | Algorithm::AesCtr | Algorithm::AesGcm | Algorithm::AesKw | Algorithm::Hmac(_) => {
                let alg = secret_alg(key.algorithm, key.secret.len());
                if !alg.is_empty() {
                    add("alg", json_text(&alg));
                }
                add("kty", json_text("oct"));
                add("k", bytes(&key.secret));
            }
            Algorithm::Ecdsa(curve) | Algorithm::Ecdh(curve) => {
                let size = field_size(curve);
                add("kty", json_text("EC"));
                add("x", bytes(&key.public[1..=size]));
                add("y", bytes(&key.public[1 + size..]));
                add("crv", json_text(curve.name()));
                if key.kind == Kind::Private {
                    add("d", bytes(&key.secret));
                }
            }
            Algorithm::Ed25519 | Algorithm::X25519 => {
                if key.algorithm == Algorithm::Ed25519 {
                    add("alg", json_text("Ed25519"));
                }
                add("crv", json_text(key.algorithm.name()));
                if key.kind == Kind::Private {
                    add("d", bytes(&key.secret));
                }
                add("x", bytes(&key.public));
                add("kty", json_text("OKP"));
            }
            _ => {
                let alg = rsa_alg(key.algorithm);
                if !alg.is_empty() {
                    add("alg", json_text(&alg));
                }
                add("kty", json_text("RSA"));
                add("n", bytes(strip_zeros(&key.rsa[0])));
                add("e", bytes(strip_zeros(&key.rsa[1])));
                if key.kind == Kind::Private {
                    use ::rsa::traits::PrivateKeyParts;
                    let private = rsa_private(&key.rsa).expect("a valid key");
                    let precomputed = [private.dp(), private.dq()].map(|value| value.expect("CRT values").to_bytes_be());
                    add("d", bytes(&private.d().to_bytes_be()));
                    add("p", bytes(&private.primes()[0].to_bytes_be()));
                    add("q", bytes(&private.primes()[1].to_bytes_be()));
                    add("dp", bytes(&precomputed[0]));
                    add("dq", bytes(&precomputed[1]));
                    add("qi", bytes(&private.crt_coefficient().expect("CRT values").to_bytes_be()));
                }
            }
        }
        Json::object(entries)
    }

    /// The JWK `alg` of an AES or HMAC key.
    fn secret_alg(algorithm: Algorithm, bytes: usize) -> ::std::string::String {
        let mode = match algorithm {
            Algorithm::AesCbc => "CBC",
            Algorithm::AesCtr => "CTR",
            Algorithm::AesGcm => "GCM",
            Algorithm::AesKw => "KW",
            // Node.js has no JWK `alg` for an HMAC key of a SHA3 hash.
            Algorithm::Hmac(Hash::Sha3_256 | Hash::Sha3_384 | Hash::Sha3_512) => {
                return ::std::string::String::new();
            }
            Algorithm::Hmac(hash) => {
                return ::std::format!("HS{}", hash_name(hash).trim_start_matches("SHA-"));
            }
            _ => "",
        };
        ::std::format!("A{}{mode}", bytes * 8)
    }

    /// The JWK `alg` of an RSA key.
    fn rsa_alg(algorithm: Algorithm) -> ::std::string::String {
        let bits = |hash: Hash| hash_name(hash).trim_start_matches("SHA-");
        match algorithm {
            // Node.js has none for the SHA3 hashes.
            Algorithm::RsaOaep(Hash::Sha3_256 | Hash::Sha3_384 | Hash::Sha3_512)
            | Algorithm::RsaPss(Hash::Sha3_256 | Hash::Sha3_384 | Hash::Sha3_512)
            | Algorithm::RsaPkcs1(Hash::Sha3_256 | Hash::Sha3_384 | Hash::Sha3_512) => ::std::string::String::new(),
            Algorithm::RsaOaep(Hash::Sha1) => "RSA-OAEP".into(),
            Algorithm::RsaOaep(hash) => ::std::format!("RSA-OAEP-{}", bits(hash)),
            Algorithm::RsaPss(hash) => ::std::format!("PS{}", bits(hash)),
            Algorithm::RsaPkcs1(hash) => ::std::format!("RS{}", bits(hash)),
            _ => ::std::string::String::new(),
        }
    }

    fn data_error(message: &str) -> Error {
        dom_exception("DataError", message)
    }

    /// The members of a JSON Web Key an import reads, converted as WebIDL converts a
    /// `JsonWebKey` dictionary (strings by `ToString`, `ext` by `ToBoolean`).
    struct Jwk {
        value: Json,
    }

    impl Jwk {
        fn text(&self, name: &str) -> Result<Option<Vec<u16>>, Error> {
            match self.value.get(&units(name))? {
                Json::Undefined => Ok(None),
                value => value.to_text().map(Some),
            }
        }

        fn is(&self, name: &str, expected: &str) -> Result<bool, Error> {
            Ok(self.text(name)?.is_some_and(|text| text == units(expected)))
        }

        fn bytes(&self, name: &str) -> Result<Option<Vec<u8>>, Error> {
            Ok(self.text(name)?.map(|text| from_base64(&text)))
        }

        /// The checks of `kty`, `use`, `key_ops` and `ext` every import makes, in order.
        fn check_common(&self, kty: &str, usage: Option<&str>, extractable: bool, usages: &[u8]) -> Result<(), Error> {
            match self.text("kty")? {
                None => return Err(invalid_key_data()),
                Some(text) if text.is_empty() => return Err(invalid_key_data()),
                Some(text) if text != units(kty) => return Err(data_error("Invalid JWK \"kty\" Parameter")),
                Some(_) => {}
            }
            self.check_rest(usage, extractable, usages)
        }

        fn check_rest(&self, usage: Option<&str>, extractable: bool, usages: &[u8]) -> Result<(), Error> {
            if let Some(usage) = usage
                && !usages.is_empty()
                && self.text("use")?.is_some_and(|text| text != units(usage))
            {
                return Err(data_error("Invalid JWK \"use\" Parameter"));
            }
            self.check_key_ops(usages)?;
            let ext = self.value.get(&units("ext"))?;
            if !ext.is_undefined() && !ext.truthy() && extractable {
                return Err(data_error("JWK \"ext\" Parameter and extractable mismatch"));
            }
            Ok(())
        }

        fn check_key_ops(&self, usages: &[u8]) -> Result<(), Error> {
            let ops = self.value.get(&units("key_ops"))?;
            if ops.is_undefined() {
                return Ok(());
            }
            let mut names = Vec::new();
            for op in ops.values()? {
                names.push(op.to_text()?);
            }
            let mut seen = 0_u32;
            for name in &names {
                if let Some(index) = USAGE_NAMES.iter().position(|known| units(known) == *name) {
                    if seen & 1 << index != 0 {
                        return Err(data_error("Duplicate key operation"));
                    }
                    seen |= 1 << index;
                }
            }
            if usages.iter().any(|code| !names.contains(&units(USAGE_NAMES[usize::from(code - 1)]))) {
                return Err(data_error("Key operations and usage mismatch"));
            }
            Ok(())
        }

        /// Whether the key's `alg` is set and none of `allowed` (an empty name, Node.js's for an
        /// algorithm without one, allows any).
        fn alg_mismatch(&self, allowed: &[&str]) -> Result<bool, Error> {
            if allowed.contains(&"") {
                return Ok(false);
            }
            Ok(self.text("alg")?.is_some_and(|alg| !allowed.iter().any(|name| units(name) == alg)))
        }
    }

    fn alg_error() -> Error {
        data_error("JWK \"alg\" does not match the requested algorithm")
    }

    /// `crypto.subtle.importKey('jwk', keyData, algorithm, extractable, usages)`. `kind` is the
    /// algorithm as `import_asymmetric` numbers them, then AES-CBC (7), AES-CTR (8), AES-GCM
    /// (9), AES-KW (10), HMAC (11), PBKDF2 (12) and HKDF (13); `param` is the named curve or
    /// hash.
    #[allow(clippy::too_many_arguments)]
    pub fn import_key_jwk(
        subtle: Subtle,
        jwk: Json,
        kind: f64,
        param: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        if !matches!(jwk, Json::Object(_) | Json::Array(_)) {
            return Promise::rejected(Error::new(
                "TypeError",
                units("Failed to execute 'importKey' on 'SubtleCrypto': 2nd argument can not be converted to a dictionary"),
            ));
        }
        import_jwk_value(subtle, jwk, kind, param, extractable, usages)
    }

    /// `importKey('jwk', ...)` of a value WebIDL has converted (or `unwrapKey` parsed).
    fn import_jwk_value(
        subtle: Subtle,
        jwk: Json,
        kind: f64,
        param: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let jwk = Jwk { value: jwk };
        match kind as u32 {
            7..=10 => match import_aes_jwk(&jwk, aes_alg_from_kind(kind - 7.0), extractable, usages) {
                Ok(secret) => import_aes(aes_alg_from_kind(kind - 7.0), &secret, extractable, usages),
                Err(error) => Promise::rejected(error),
            },
            11 => {
                let hash = match hash_param(param, "HmacImportParams") {
                    Ok(hash) => hash,
                    Err(error) => return Promise::rejected(error),
                };
                match import_hmac_jwk(&jwk, hash, extractable, usages) {
                    Ok(secret) => import_hmac(subtle, &secret, param, extractable, usages),
                    Err(error) => Promise::rejected(error),
                }
            }
            12 | 13 => Promise::rejected(dom_exception(
                "NotSupportedError",
                &::std::format!("Unable to import {} using jwk format", if kind == 12.0 { "PBKDF2" } else { "HKDF" }),
            )),
            _ => {
                let algorithm = match asymmetric_named(kind, param, "RsaHashedImportParams") {
                    Ok(algorithm) => algorithm,
                    Err(error) => return Promise::rejected(error),
                };
                match import_asymmetric_jwk(&jwk, algorithm, extractable, usages) {
                    Ok(key) => finish_import(key),
                    Err(error) => Promise::rejected(error),
                }
            }
        }
    }

    fn import_aes_jwk(jwk: &Jwk, algorithm: Algorithm, extractable: bool, usages: &[u8]) -> Result<Vec<u8>, Error> {
        let allowed = if algorithm == Algorithm::AesKw { WRAP_KEY | UNWRAP_KEY } else { ENCRYPT | DECRYPT | WRAP_KEY | UNWRAP_KEY };
        if usage_bits(usages) & !allowed != 0 {
            return Err(dom_exception("SyntaxError", "Unsupported key usage for an AES key"));
        }
        jwk.check_common("oct", Some("enc"), extractable, usages)?;
        let secret = jwk.bytes("k")?.ok_or_else(invalid_key_data)?;
        if !matches!(secret.len(), 16 | 24 | 32) {
            return Err(data_error("Invalid key length"));
        }
        if jwk.alg_mismatch(&[&secret_alg(algorithm, secret.len())])? {
            return Err(alg_error());
        }
        Ok(secret)
    }

    fn import_hmac_jwk(jwk: &Jwk, hash: Hash, extractable: bool, usages: &[u8]) -> Result<Vec<u8>, Error> {
        if usage_bits(usages) & !(SIGN | VERIFY) != 0 {
            return Err(dom_exception("SyntaxError", "Unsupported key usage for HMAC key"));
        }
        jwk.check_common("oct", Some("sig"), extractable, usages)?;
        if jwk.alg_mismatch(&[&secret_alg(Algorithm::Hmac(hash), 0)])? {
            return Err(alg_error());
        }
        jwk.bytes("k")?.ok_or_else(invalid_key_data)
    }

    fn import_asymmetric_jwk(jwk: &Jwk, algorithm: Algorithm, extractable: bool, usages: &[u8]) -> Result<KeyData, Error> {
        let public = jwk.text("d")?.is_none();
        let usage = match algorithm {
            Algorithm::Ecdh(_) | Algorithm::X25519 | Algorithm::RsaOaep(_) => "enc",
            _ => "sig",
        };
        let kind = if public { Kind::Public } else { Kind::Private };
        let mut key = new_key(algorithm, kind, extractable, usages);
        match algorithm {
            Algorithm::Ecdsa(curve) | Algorithm::Ecdh(curve) => {
                match jwk.text("kty")? {
                    None => return Err(invalid_key_data()),
                    Some(text) if text.is_empty() => return Err(invalid_key_data()),
                    Some(text) if text != units("EC") => return Err(data_error("Invalid JWK \"kty\" Parameter")),
                    Some(_) => {}
                }
                if !jwk.is("crv", curve.name())? {
                    return Err(data_error("JWK \"crv\" does not match the requested algorithm"));
                }
                check_import_usages(algorithm, public, usages)?;
                jwk.check_rest(Some(usage), extractable, usages)?;
                if matches!(algorithm, Algorithm::Ecdsa(_)) {
                    let alg = match curve {
                        Curve::P256 => "ES256",
                        Curve::P384 => "ES384",
                        Curve::P521 => "ES512",
                    };
                    if jwk.alg_mismatch(&[alg])? {
                        return Err(alg_error());
                    }
                }
                let size = field_size(curve);
                let coordinate = |name: &str| -> Result<Vec<u8>, Error> {
                    let bytes = jwk.bytes(name)?.ok_or_else(invalid_key_data)?;
                    if bytes.len() > size {
                        return Err(invalid_key_data());
                    }
                    Ok(left_pad(bytes, size))
                };
                let mut point = ::std::vec![0x04];
                point.extend_from_slice(&coordinate("x")?);
                point.extend_from_slice(&coordinate("y")?);
                key.public = ec_point(curve, &point).ok_or_else(invalid_key_data)?;
                if !public {
                    let (secret, derived) = ec_private(curve, &coordinate("d")?).ok_or_else(invalid_key_data)?;
                    if derived != key.public {
                        return Err(invalid_key_data());
                    }
                    key.secret = secret;
                }
            }
            Algorithm::Ed25519 | Algorithm::X25519 => {
                match jwk.text("kty")? {
                    None => return Err(invalid_key_data()),
                    Some(text) if text.is_empty() => return Err(invalid_key_data()),
                    Some(text) if text != units("OKP") => return Err(data_error("Invalid JWK \"kty\" Parameter")),
                    Some(_) => {}
                }
                if !jwk.is("crv", algorithm.name())? {
                    return Err(data_error("JWK \"crv\" Parameter and algorithm name mismatch"));
                }
                jwk.check_rest(Some(usage), extractable, usages)?;
                if algorithm == Algorithm::Ed25519 && jwk.alg_mismatch(&["Ed25519", "EdDSA"])? {
                    return Err(alg_error());
                }
                check_import_usages(algorithm, public, usages)?;
                let x: [u8; 32] = jwk
                    .bytes("x")?
                    .and_then(|bytes| bytes.try_into().ok())
                    .ok_or_else(invalid_key_data)?;
                key.public = x.to_vec();
                if !public {
                    let d: [u8; 32] = jwk
                        .bytes("d")?
                        .and_then(|bytes| bytes.try_into().ok())
                        .ok_or_else(invalid_key_data)?;
                    if okp_public(algorithm, &d) != key.public {
                        return Err(invalid_key_data());
                    }
                    key.secret = d.to_vec();
                }
            }
            _ => {
                match jwk.text("kty")? {
                    None => return Err(invalid_key_data()),
                    Some(text) if text.is_empty() => return Err(invalid_key_data()),
                    Some(text) if text != units("RSA") => return Err(data_error("Invalid JWK \"kty\" Parameter")),
                    Some(_) => {}
                }
                check_import_usages(algorithm, public, usages)?;
                jwk.check_rest(Some(usage), extractable, usages)?;
                if jwk.alg_mismatch(&[&rsa_alg(algorithm)])? {
                    return Err(alg_error());
                }
                let names: &[&str] = if public { &["n", "e"] } else { &["n", "e", "d", "p", "q", "dp", "dq", "qi"] };
                let mut parts = Vec::new();
                for name in names {
                    let bytes = jwk.bytes(name)?.ok_or_else(invalid_key_data)?;
                    if strip_zeros(&bytes).is_empty() {
                        return Err(invalid_key_data());
                    }
                    parts.push(strip_zeros(&bytes).to_vec());
                }
                parts.truncate(5);
                if !public {
                    rsa_private(&parts).ok_or_else(invalid_key_data)?;
                }
                key.rsa = parts;
            }
        }
        Ok(key)
    }
    // @end-helper

    // @helper host_subtle_wrap
    /// The bytes `exportKey(format, key)` gives, as `wrapKey` exports them first: `format` is
    /// `raw` (0), `spki` (1), `pkcs8` (2) or `jwk` (3, the JSON text as UTF-8, padded with spaces
    /// to whole 8-byte blocks for AES-KW, as Node.js pads it).
    fn wrap_export(format: f64, key: &KeyData, aes_kw: bool) -> Result<Vec<u8>, Error> {
        match format as u32 {
            0 => raw_export_checked(key),
            1 => {
                exportable(key, "spki")?;
                if key.kind != Kind::Public {
                    return Err(unexportable(key, "spki"));
                }
                Ok(spki_der(key))
            }
            2 => {
                exportable(key, "pkcs8")?;
                if key.kind != Kind::Private {
                    return Err(unexportable(key, "pkcs8"));
                }
                Ok(pkcs8_der(key))
            }
            _ => {
                exportable(key, "jwk")?;
                let mut text = Vec::new();
                // A JSON Web Key holds only strings, booleans and an array of strings.
                let _ = jwk_value(key).json_write(&mut text);
                while aes_kw && !text.len().is_multiple_of(8) {
                    text.push(u16::from(b' '));
                }
                Ok(::std::string::String::from_utf16_lossy(&text).into_bytes())
            }
        }
    }

    /// The ciphers of `wrapKey` and `unwrapKey`: the AES ones of `wrap_cipher`, or RSA-OAEP (4,
    /// `extra` its label).
    #[allow(clippy::too_many_arguments)]
    fn any_wrap_cipher(
        kind: f64,
        wrap: bool,
        key: CryptoKey,
        iv: &[u8],
        number: f64,
        extra: &[u8],
        data: &[u8],
    ) -> Promise<Vec<u8>> {
        match (kind as u32, wrap) {
            (4, true) => rsa_oaep_encrypt(WRAP_KEY, extra, key, data),
            (4, false) => rsa_oaep_decrypt(UNWRAP_KEY, extra, key, data),
            _ => wrap_cipher(kind, wrap, key, iv, number, extra, data),
        }
    }

    /// `crypto.subtle.wrapKey(format, key, wrappingKey, algorithm)`: the key exported in
    /// `format` (see `wrap_export`), then encrypted (see `any_wrap_cipher`) with a wrapping key
    /// that allows `wrapKey`.
    #[allow(clippy::too_many_arguments)]
    pub fn wrap_key(
        _: Subtle,
        format: f64,
        key: CryptoKey,
        wrapping_key: CryptoKey,
        kind: f64,
        iv: &[u8],
        number: f64,
        extra: &[u8],
    ) -> Promise<Vec<u8>> {
        match wrap_export(format, &key.0, kind == 3.0) {
            Ok(bytes) => {
                let (iv, extra) = (iv.to_vec(), extra.to_vec());
                after_export(move || any_wrap_cipher(kind, true, wrapping_key, &iv, number, &extra, &bytes))
            }
            Err(error) => rejected_later(error),
        }
    }

    /// Imports unwrapped bytes in `format` (see `wrap_export`): `target` numbers the algorithm
    /// as `import_key_jwk` does and `param` is its named curve or hash. A JSON Web Key that is
    /// not JSON rejects with Node.js's `DataError`.
    #[allow(clippy::too_many_arguments)]
    fn import_unwrapped(
        subtle: Subtle,
        format: f64,
        bytes: &[u8],
        target: f64,
        param: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        match format as u32 {
            3 => {
                let text: Vec<u16> = ::std::string::String::from_utf8_lossy(bytes).encode_utf16().collect();
                match super::__tsr_dyn::json_parse(&text) {
                    Ok(jwk) => import_jwk_value(subtle, jwk, target, param, extractable, usages),
                    Err(_) => Promise::rejected(data_error("Invalid wrapped JWK key")),
                }
            }
            _ if target < 7.0 => import_asymmetric(subtle, format, bytes, target, param, extractable, usages),
            _ => import_secret_raw(subtle, target, bytes, param, extractable, usages),
        }
    }

    /// `crypto.subtle.unwrapKey(format, wrapped, unwrappingKey, algorithm, target,
    /// extractable, usages)`: the bytes decrypted (see `any_wrap_cipher`) with a key that
    /// allows `unwrapKey`, then imported (see `import_unwrapped`).
    #[allow(clippy::too_many_arguments)]
    pub fn unwrap_key(
        subtle: Subtle,
        format: f64,
        wrapped: &[u8],
        unwrapping_key: CryptoKey,
        kind: f64,
        iv: &[u8],
        number: f64,
        extra: &[u8],
        target: f64,
        param: &[u16],
        extractable: bool,
        usages: &[u8],
    ) -> Promise<CryptoKey> {
        let param = param.to_vec();
        let usages = usages.to_vec();
        any_wrap_cipher(kind, false, unwrapping_key, iv, number, extra, wrapped).then_promise(
            move |bytes| Ok(import_unwrapped(subtle, format, &bytes, target, &param, extractable, &usages)),
            Err,
        )
    }
    // @end-helper
}
