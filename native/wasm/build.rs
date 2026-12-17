// The emitter recurses as deeply as the source program's expressions nest (the native binary
// gives it a 256 MiB thread); a WebAssembly module has one stack, set when it is linked.
fn main() {
    println!("cargo:rustc-link-arg-cdylib=-zstack-size=33554432");
}
