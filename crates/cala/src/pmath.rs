//! The engine's transcendental functions (`exp`, `ln`, `powf`, `sin`, `cos`, ...), from the `libm`
//! crate on every target. std's differ by target: the wasm32 build has a port of musl's libm, a
//! native build the platform's, which round some results differently. With these, a native build
//! (`qc_eval`, the crate's tests) computes this crate's math as the app's wasm32 build does;
//! `clippy.toml` keeps std's out of the engine. Still target-dependent, so not bit-identical across
//! hosts: the FFTs of motion registration (`rustfft`), the GEMMs of the compression
//! (`matrixmultiply`, fused multiply-adds on native targets) and `calab-numerics` (its QR calls
//! `hypot`). Discover and the trace solve on preprocessed frames use none of them.

/// `libm` versions of the float methods the engine uses.
pub(crate) trait Pm: Sized {
    fn pexp(self) -> Self;
    fn pexp2(self) -> Self;
    fn pexp_m1(self) -> Self;
    fn pln(self) -> Self;
    fn pln_1p(self) -> Self;
    fn ppowf(self, y: Self) -> Self;
    fn psin(self) -> Self;
    fn pcos(self) -> Self;
    fn psin_cos(self) -> (Self, Self);
    fn patan2(self, x: Self) -> Self;
    fn phypot(self, y: Self) -> Self;
}

impl Pm for f64 {
    fn pexp(self) -> f64 {
        libm::exp(self)
    }
    fn pexp2(self) -> f64 {
        libm::exp2(self)
    }
    fn pexp_m1(self) -> f64 {
        libm::expm1(self)
    }
    fn pln(self) -> f64 {
        libm::log(self)
    }
    fn pln_1p(self) -> f64 {
        libm::log1p(self)
    }
    fn ppowf(self, y: f64) -> f64 {
        libm::pow(self, y)
    }
    fn psin(self) -> f64 {
        libm::sin(self)
    }
    fn pcos(self) -> f64 {
        libm::cos(self)
    }
    fn psin_cos(self) -> (f64, f64) {
        (libm::sin(self), libm::cos(self))
    }
    fn patan2(self, x: f64) -> f64 {
        libm::atan2(self, x)
    }
    fn phypot(self, y: f64) -> f64 {
        libm::hypot(self, y)
    }
}

impl Pm for f32 {
    fn pexp(self) -> f32 {
        libm::expf(self)
    }
    fn pexp2(self) -> f32 {
        libm::exp2f(self)
    }
    fn pexp_m1(self) -> f32 {
        libm::expm1f(self)
    }
    fn pln(self) -> f32 {
        libm::logf(self)
    }
    fn pln_1p(self) -> f32 {
        libm::log1pf(self)
    }
    fn ppowf(self, y: f32) -> f32 {
        libm::powf(self, y)
    }
    fn psin(self) -> f32 {
        libm::sinf(self)
    }
    fn pcos(self) -> f32 {
        libm::cosf(self)
    }
    fn psin_cos(self) -> (f32, f32) {
        (libm::sinf(self), libm::cosf(self))
    }
    fn patan2(self, x: f32) -> f32 {
        libm::atan2f(self, x)
    }
    fn phypot(self, y: f32) -> f32 {
        libm::hypotf(self, y)
    }
}
