// JavaScript's Math functions as V8 computes them, so results match Node bit for bit.
//
// V8 13.6 (src/base/ieee754.cc) uses fdlibm for these functions. The ports below follow that
// source operation by operation, with the following notice:
//
// ====================================================
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
//
// Developed at SunSoft, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this
// software is freely granted, provided that this notice
// is preserved.
// ====================================================
#[allow(dead_code, clippy::all, clippy::pedantic)]
mod __tsr_math_ops {
    // @helper math_words
    fn high(x: f64) -> i32 {
        (x.to_bits() >> 32) as i32
    }

    fn low(x: f64) -> u32 {
        x.to_bits() as u32
    }

    fn words(high: i32, low: u32) -> f64 {
        f64::from_bits(((high as u32 as u64) << 32) | low as u64)
    }

    fn with_high(x: f64, high: i32) -> f64 {
        words(high, low(x))
    }

    fn with_low(x: f64, low: u32) -> f64 {
        words(self::high(x), low)
    }

    // @end-helper
    // @helper math_rem_pio2
    const TWO_OVER_PI: [i32; 66] = [
        0xA2F983, 0x6E4E44, 0x1529FC, 0x2757D1, 0xF534DD, 0xC0DB62, 0x95993C, 0x439041, 0xFE5163,
        0xABDEBB, 0xC561B7, 0x246E3A, 0x424DD2, 0xE00649, 0x2EEA09, 0xD1921C, 0xFE1DEB, 0x1CB129,
        0xA73EE8, 0x8235F5, 0x2EBB44, 0x84E99C, 0x7026B4, 0x5F7E41, 0x3991D6, 0x398353, 0x39F49C,
        0x845F8B, 0xBDF928, 0x3B1FF8, 0x97FFDE, 0x05980F, 0xEF2F11, 0x8B5A0A, 0x6D1F6D, 0x367ECF,
        0x27CB09, 0xB74F46, 0x3F669E, 0x5FEA2D, 0x7527BA, 0xC7EBE5, 0xF17B3D, 0x0739F7, 0x8A5292,
        0xEA6BFB, 0x5FB11F, 0x8D5D08, 0x560330, 0x46FC7B, 0x6BABF0, 0xCFBC20, 0x9AF436, 0x1DA9E3,
        0x91615E, 0xE61B08, 0x659985, 0x5F14A0, 0x68408D, 0xFFD880, 0x4D7327, 0x310606, 0x1556CA,
        0x73A8C9, 0x60E27B, 0xC08C6B,
    ];

    const NPIO2_HW: [i32; 32] = [
        0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C, 0x4025FDBB,
        0x402921FB, 0x402C463A, 0x402F6A7A, 0x4031475C, 0x4032D97C, 0x40346B9C, 0x4035FDBB,
        0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A, 0x403DD85A, 0x403F6A7A, 0x40407E4C,
        0x4041475C, 0x4042106C, 0x4042D97C, 0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB,
        0x4046C6CB, 0x40478FDB, 0x404858EB, 0x404921FB,
    ];

    /// `scalbn`: x * 2^n, exact unless the result over- or underflows.
    fn scalbn(x: f64, mut n: i32) -> f64 {
        let x1p1023 = f64::from_bits(0x7fe0000000000000);
        let x1p53 = f64::from_bits(0x4340000000000000);
        let x1p_1022 = f64::from_bits(0x0010000000000000);
        let mut y = x;
        if n > 1023 {
            y *= x1p1023;
            n -= 1023;
            if n > 1023 {
                y *= x1p1023;
                n -= 1023;
                if n > 1023 {
                    n = 1023;
                }
            }
        } else if n < -1022 {
            y *= x1p_1022 * x1p53;
            n += 1022 - 53;
            if n < -1022 {
                y *= x1p_1022 * x1p53;
                n += 1022 - 53;
                if n < -1022 {
                    n = -1022;
                }
            }
        }
        y * f64::from_bits(((0x3ff + n) as u64) << 52)
    }

    /// x reduced by multiples of pi/2: returns n and the remainder as y0 + y1.
    fn rem_pio2(x: f64) -> (i32, f64, f64) {
        let half = 5.00000000000000000000e-01;
        let two24 = 1.67772160000000000000e+07;
        let invpio2 = f64::from_bits(0x3FE45F306DC9C883);
        let pio2_1 = f64::from_bits(0x3FF921FB54400000);
        let pio2_1t = f64::from_bits(0x3DD0B4611A626331);
        let pio2_2 = f64::from_bits(0x3DD0B4611A600000);
        let pio2_2t = f64::from_bits(0x3BA3198A2E037073);
        let pio2_3 = f64::from_bits(0x3BA3198A2E000000);
        let pio2_3t = f64::from_bits(0x397B839A252049C1);
        let hx = high(x);
        let ix = hx & 0x7FFFFFFF;
        if ix <= 0x3FE921FB {
            return (0, x, 0.0);
        }
        if ix < 0x4002D97C {
            if hx > 0 {
                let mut z = x - pio2_1;
                if ix != 0x3FF921FB {
                    let y0 = z - pio2_1t;
                    return (1, y0, (z - y0) - pio2_1t);
                }
                z -= pio2_2;
                let y0 = z - pio2_2t;
                return (1, y0, (z - y0) - pio2_2t);
            }
            let mut z = x + pio2_1;
            if ix != 0x3FF921FB {
                let y0 = z + pio2_1t;
                return (-1, y0, (z - y0) + pio2_1t);
            }
            z += pio2_2;
            let y0 = z + pio2_2t;
            return (-1, y0, (z - y0) + pio2_2t);
        }
        if ix <= 0x413921FB {
            let mut t = x.abs();
            let n = (t * invpio2 + half) as i32;
            let fn_ = n as f64;
            let mut r = t - fn_ * pio2_1;
            let mut w = fn_ * pio2_1t;
            let mut y0;
            if n < 32 && ix != NPIO2_HW[(n - 1) as usize] {
                y0 = r - w;
            } else {
                let j = ix >> 20;
                y0 = r - w;
                let mut i = j - ((high(y0) >> 20) & 0x7FF);
                if i > 16 {
                    t = r;
                    w = fn_ * pio2_2;
                    r = t - w;
                    w = fn_ * pio2_2t - ((t - r) - w);
                    y0 = r - w;
                    i = j - ((high(y0) >> 20) & 0x7FF);
                    if i > 49 {
                        t = r;
                        w = fn_ * pio2_3;
                        r = t - w;
                        w = fn_ * pio2_3t - ((t - r) - w);
                        y0 = r - w;
                    }
                }
            }
            let y1 = (r - y0) - w;
            if hx < 0 {
                return (-n, -y0, -y1);
            }
            return (n, y0, y1);
        }
        if ix >= 0x7FF00000 {
            let y = x - x;
            return (0, y, y);
        }
        let mut z = with_low(0.0, low(x));
        let e0 = (ix >> 20) - 1046;
        z = with_high(z, ix - ((e0 as u32) << 20) as i32);
        let mut tx = [0.0f64; 3];
        for item in tx.iter_mut().take(2) {
            *item = (z as i32) as f64;
            z = (z - *item) * two24;
        }
        tx[2] = z;
        let mut nx = 3;
        while tx[nx - 1] == 0.0 {
            nx -= 1;
        }
        let mut y = [0.0f64; 2];
        let n = kernel_rem_pio2(&tx[..nx], &mut y, e0, 2);
        if hx < 0 {
            return (-n, -y[0], -y[1]);
        }
        (n, y[0], y[1])
    }

    fn kernel_rem_pio2(x: &[f64], y: &mut [f64; 2], e0: i32, prec: usize) -> i32 {
        const INIT_JK: [i32; 4] = [2, 3, 4, 6];
        const PIO2: [u64; 8] = [
            0x3FF921FB40000000,
            0x3E74442D00000000,
            0x3CF8469880000000,
            0x3B78CC5160000000,
            0x39F01B8380000000,
            0x387A252040000000,
            0x36E3822280000000,
            0x3569F31D00000000,
        ];
        let two24 = 1.67772160000000000000e+07;
        let twon24 = 5.96046447753906250000e-08;
        let ipio2 = &TWO_OVER_PI;
        let nx = x.len() as i32;
        let mut iq = [0i32; 20];
        let mut f = [0.0f64; 20];
        let mut fq = [0.0f64; 20];
        let mut q = [0.0f64; 20];
        let jk = INIT_JK[prec];
        let jp = jk;
        let jx = nx - 1;
        let mut jv = (e0 - 3) / 24;
        if jv < 0 {
            jv = 0;
        }
        let mut q0 = e0 - 24 * (jv + 1);
        let mut j = jv - jx;
        let m = jx + jk;
        for i in 0..=m {
            f[i as usize] = if j < 0 { 0.0 } else { ipio2[j as usize] as f64 };
            j += 1;
        }
        for i in 0..=jk {
            let mut fw = 0.0;
            for j in 0..=jx {
                fw += x[j as usize] * f[(jx + i - j) as usize];
            }
            q[i as usize] = fw;
        }
        let mut jz = jk;
        let mut z;
        let mut n;
        let mut ih;
        loop {
            // Distill q[] into iq[] in reverse.
            let mut i = 0;
            let mut j = jz;
            z = q[jz as usize];
            while j > 0 {
                let fw = ((twon24 * z) as i32) as f64;
                iq[i as usize] = (z - two24 * fw) as i32;
                z = q[(j - 1) as usize] + fw;
                i += 1;
                j -= 1;
            }
            z = scalbn(z, q0);
            z -= 8.0 * (z * 0.125).floor();
            n = z as i32;
            z -= n as f64;
            ih = 0;
            if q0 > 0 {
                let i = iq[(jz - 1) as usize] >> (24 - q0);
                n += i;
                iq[(jz - 1) as usize] -= i << (24 - q0);
                ih = iq[(jz - 1) as usize] >> (23 - q0);
            } else if q0 == 0 {
                ih = iq[(jz - 1) as usize] >> 23;
            } else if z >= 0.5 {
                ih = 2;
            }
            if ih > 0 {
                n += 1;
                let mut carry = 0;
                for item in iq.iter_mut().take(jz as usize) {
                    let j = *item;
                    if carry == 0 {
                        if j != 0 {
                            carry = 1;
                            *item = 0x1000000 - j;
                        }
                    } else {
                        *item = 0xFFFFFF - j;
                    }
                }
                if q0 > 0 {
                    match q0 {
                        1 => iq[(jz - 1) as usize] &= 0x7FFFFF,
                        2 => iq[(jz - 1) as usize] &= 0x3FFFFF,
                        _ => {}
                    }
                }
                if ih == 2 {
                    z = 1.0 - z;
                    if carry != 0 {
                        z -= scalbn(1.0, q0);
                    }
                }
            }
            if z == 0.0 {
                let mut j = 0;
                let mut i = jz - 1;
                while i >= jk {
                    j |= iq[i as usize];
                    i -= 1;
                }
                if j == 0 {
                    let mut k = 1;
                    while jk >= k && iq[(jk - k) as usize] == 0 {
                        k += 1;
                    }
                    for i in (jz + 1)..=(jz + k) {
                        f[(jx + i) as usize] = ipio2[(jv + i) as usize] as f64;
                        let mut fw = 0.0;
                        for j in 0..=jx {
                            fw += x[j as usize] * f[(jx + i - j) as usize];
                        }
                        q[i as usize] = fw;
                    }
                    jz += k;
                    continue;
                }
            }
            break;
        }
        if z == 0.0 {
            jz -= 1;
            q0 -= 24;
            while iq[jz as usize] == 0 {
                jz -= 1;
                q0 -= 24;
            }
        } else {
            z = scalbn(z, -q0);
            if z >= two24 {
                let fw = ((twon24 * z) as i32) as f64;
                iq[jz as usize] = (z - two24 * fw) as i32;
                jz += 1;
                q0 += 24;
                iq[jz as usize] = fw as i32;
            } else {
                iq[jz as usize] = z as i32;
            }
        }
        let mut fw = scalbn(1.0, q0);
        let mut i = jz;
        while i >= 0 {
            q[i as usize] = fw * iq[i as usize] as f64;
            fw *= twon24;
            i -= 1;
        }
        let mut i = jz;
        while i >= 0 {
            let mut fw = 0.0;
            let mut k = 0;
            while k <= jp && k <= jz - i {
                fw += f64::from_bits(PIO2[k as usize]) * q[(i + k) as usize];
                k += 1;
            }
            fq[(jz - i) as usize] = fw;
            i -= 1;
        }
        // prec 2: two doubles.
        let mut fw = 0.0;
        let mut i = jz;
        while i >= 0 {
            fw += fq[i as usize];
            i -= 1;
        }
        y[0] = if ih == 0 { fw } else { -fw };
        fw = fq[0] - fw;
        for i in 1..=jz {
            fw += fq[i as usize];
        }
        y[1] = if ih == 0 { fw } else { -fw };
        n & 7
    }

    // @end-helper
    // @helper math_k_tan
    fn kernel_tan(mut x: f64, mut y: f64, iy: i32) -> f64 {
        const T: [u64; 13] = [
            0x3FD5555555555563,
            0x3FC111111110FE7A,
            0x3FABA1BA1BB341FE,
            0x3F9664F48406D637,
            0x3F8226E3E96E8493,
            0x3F6D6D22C9560328,
            0x3F57DBC8FEE08315,
            0x3F4344D8F2F26501,
            0x3F3026F71A8D1068,
            0x3F147E88A03792A6,
            0x3F12B80F32F0A7E9,
            0xBEF375CBDB605373,
            0x3EFB2A7074BF7AD4,
        ];
        let t = |i: usize| f64::from_bits(T[i]);
        let one = 1.0;
        let pio4 = f64::from_bits(0x3FE921FB54442D18);
        let pio4lo = f64::from_bits(0x3C81A62633145C07);
        let hx = high(x);
        let ix = hx & 0x7FFFFFFF;
        if ix < 0x3E300000 && (x as i32) == 0 {
            if ((ix as u32 | low(x)) | (iy + 1) as u32) == 0 {
                return one / x.abs();
            } else if iy == 1 {
                return x;
            } else {
                let w = x + y;
                let z = with_low(w, 0);
                let v = y - (z - x);
                let a = -one / w;
                let t = with_low(a, 0);
                let s = one + t * z;
                return t + a * (s + t * v);
            }
        }
        if ix >= 0x3FE59428 {
            if hx < 0 {
                x = -x;
                y = -y;
            }
            let z = pio4 - x;
            let w = pio4lo - y;
            x = z + w;
            y = 0.0;
        }
        let z = x * x;
        let w = z * z;
        let mut r = t(1) + w * (t(3) + w * (t(5) + w * (t(7) + w * (t(9) + w * t(11)))));
        let v = z * (t(2) + w * (t(4) + w * (t(6) + w * (t(8) + w * (t(10) + w * t(12))))));
        let s = z * x;
        r = y + z * (s * (r + v) + y);
        r += t(0) * s;
        let w = x + r;
        if ix >= 0x3FE59428 {
            let v = iy as f64;
            return (1 - ((hx >> 30) & 2)) as f64 * (v - 2.0 * (x - (w * w / (w + v) - r)));
        }
        if iy == 1 {
            return w;
        }
        let z = with_low(w, 0);
        let v = r - (z - x);
        let a = -1.0 / w;
        let t = with_low(a, 0);
        let s = 1.0 + t * z;
        t + a * (s + t * v)
    }

    // @end-helper
    // @helper math_tan
    pub(super) fn tan(x: f64) -> f64 {
        let ix = high(x) & 0x7FFFFFFF;
        if ix <= 0x3FE921FB {
            return kernel_tan(x, 0.0, 1);
        }
        if ix >= 0x7FF00000 {
            return x - x;
        }
        let (n, y0, y1) = rem_pio2(x);
        kernel_tan(y0, y1, 1 - ((n & 1) << 1))
    }

    // @end-helper
    // @helper math_asin_acos
    const PS0: u64 = 0x3FC5555555555555;
    const PS1: u64 = 0xBFD4D61203EB6F7D;
    const PS2: u64 = 0x3FC9C1550E884455;
    const PS3: u64 = 0xBFA48228B5688F3B;
    const PS4: u64 = 0x3F49EFE07501B288;
    const PS5: u64 = 0x3F023DE10DFDF709;
    const QS1: u64 = 0xC0033A271C8A2D4B;
    const QS2: u64 = 0x40002AE59C598AC8;
    const QS3: u64 = 0xBFE6066C1B8D0159;
    const QS4: u64 = 0x3FB3B8C5B12E9282;

    fn asin_p(z: f64) -> f64 {
        let c = f64::from_bits;
        z * (c(PS0) + z * (c(PS1) + z * (c(PS2) + z * (c(PS3) + z * (c(PS4) + z * c(PS5))))))
    }

    fn asin_q(z: f64) -> f64 {
        let c = f64::from_bits;
        1.0 + z * (c(QS1) + z * (c(QS2) + z * (c(QS3) + z * c(QS4))))
    }

    // @end-helper
    // @helper math_acos
    pub(super) fn acos(x: f64) -> f64 {
        let pi = f64::from_bits(0x400921FB54442D18);
        let pio2_hi = f64::from_bits(0x3FF921FB54442D18);
        let pio2_lo = f64::from_bits(0x3C91A62633145C07);
        let hx = high(x);
        let ix = hx & 0x7FFFFFFF;
        if ix >= 0x3FF00000 {
            if ((ix - 0x3FF00000) as u32 | low(x)) == 0 {
                return if hx > 0 { 0.0 } else { pi + 2.0 * pio2_lo };
            }
            return f64::NAN;
        }
        if ix < 0x3FE00000 {
            if ix <= 0x3C600000 {
                return pio2_hi + pio2_lo;
            }
            let z = x * x;
            let r = asin_p(z) / asin_q(z);
            pio2_hi - (x - (pio2_lo - x * r))
        } else if hx < 0 {
            let z = (1.0 + x) * 0.5;
            let p = asin_p(z);
            let q = asin_q(z);
            let s = z.sqrt();
            let r = p / q;
            let w = r * s - pio2_lo;
            pi - 2.0 * (s + w)
        } else {
            let z = (1.0 - x) * 0.5;
            let s = z.sqrt();
            let df = with_low(s, 0);
            let c = (z - df * df) / (s + df);
            let r = asin_p(z) / asin_q(z);
            let w = r * s + c;
            2.0 * (df + w)
        }
    }

    // @end-helper
    // @helper math_asin
    pub(super) fn asin(x: f64) -> f64 {
        let huge = 1.000e+300;
        let pio2_hi = f64::from_bits(0x3FF921FB54442D18);
        let pio2_lo = f64::from_bits(0x3C91A62633145C07);
        let pio4_hi = f64::from_bits(0x3FE921FB54442D18);
        let mut t = 0.0;
        let hx = high(x);
        let ix = hx & 0x7FFFFFFF;
        if ix >= 0x3FF00000 {
            if ((ix - 0x3FF00000) as u32 | low(x)) == 0 {
                return x * pio2_hi + x * pio2_lo;
            }
            return f64::NAN;
        } else if ix < 0x3FE00000 {
            if ix < 0x3E400000 {
                if huge + x > 1.0 {
                    return x;
                }
            } else {
                t = x * x;
            }
            let w = asin_p(t) / asin_q(t);
            return x + x * w;
        }
        let w = 1.0 - x.abs();
        t = w * 0.5;
        let p = asin_p(t);
        let q = asin_q(t);
        let s = t.sqrt();
        if ix >= 0x3FEF3333 {
            let w = p / q;
            t = pio2_hi - (2.0 * (s + s * w) - pio2_lo);
        } else {
            let w = with_low(s, 0);
            let c = (t - w * w) / (s + w);
            let r = p / q;
            let p = 2.0 * s * r - (pio2_lo - 2.0 * c);
            let q = pio4_hi - 2.0 * w;
            t = pio4_hi - (p - q);
        }
        if hx > 0 { t } else { -t }
    }

    // @end-helper
    // @helper math_atan
    pub(super) fn atan(mut x: f64) -> f64 {
        const ATANHI: [u64; 4] = [
            0x3FDDAC670561BB4F,
            0x3FE921FB54442D18,
            0x3FEF730BD281F69B,
            0x3FF921FB54442D18,
        ];
        const ATANLO: [u64; 4] = [
            0x3C7A2B7F222F65E2,
            0x3C81A62633145C07,
            0x3C7007887AF0CBBD,
            0x3C91A62633145C07,
        ];
        const AT: [u64; 11] = [
            0x3FD555555555550D,
            0xBFC999999998EBC4,
            0x3FC24924920083FF,
            0xBFBC71C6FE231671,
            0x3FB745CDC54C206E,
            0xBFB3B0F2AF749A6D,
            0x3FB10D66A0D03D51,
            0xBFADDE2D52DEFD9A,
            0x3FA97B4B24760DEB,
            0xBFA2B4442C6A6C2F,
            0x3F90AD3AE322DA11,
        ];
        let at = |i: usize| f64::from_bits(AT[i]);
        let huge = 1.0e300;
        let hx = high(x);
        let ix = hx & 0x7FFFFFFF;
        let id: i32;
        if ix >= 0x44100000 {
            if ix > 0x7FF00000 || (ix == 0x7FF00000 && low(x) != 0) {
                return x + x;
            }
            let hi = f64::from_bits(ATANHI[3]);
            let lo = f64::from_bits(ATANLO[3]);
            return if hx > 0 { hi + lo } else { -hi - lo };
        }
        if ix < 0x3FDC0000 {
            if ix < 0x3E400000 && huge + x > 1.0 {
                return x;
            }
            id = -1;
        } else {
            x = x.abs();
            if ix < 0x3FF30000 {
                if ix < 0x3FE60000 {
                    id = 0;
                    x = (2.0 * x - 1.0) / (2.0 + x);
                } else {
                    id = 1;
                    x = (x - 1.0) / (x + 1.0);
                }
            } else if ix < 0x40038000 {
                id = 2;
                x = (x - 1.5) / (1.0 + 1.5 * x);
            } else {
                id = 3;
                x = -1.0 / x;
            }
        }
        let z = x * x;
        let w = z * z;
        let s1 = z * (at(0) + w * (at(2) + w * (at(4) + w * (at(6) + w * (at(8) + w * at(10))))));
        let s2 = w * (at(1) + w * (at(3) + w * (at(5) + w * (at(7) + w * at(9)))));
        if id < 0 {
            return x - x * (s1 + s2);
        }
        let z = f64::from_bits(ATANHI[id as usize])
            - ((x * (s1 + s2) - f64::from_bits(ATANLO[id as usize])) - x);
        if hx < 0 { -z } else { z }
    }

    // @end-helper
    // @helper math_atan2
    pub(super) fn atan2(y: f64, x: f64) -> f64 {
        let tiny = 1.0e-300;
        let pi_o_4 = f64::from_bits(0x3FE921FB54442D18);
        let pi_o_2 = f64::from_bits(0x3FF921FB54442D18);
        let pi = f64::from_bits(0x400921FB54442D18);
        let pi_lo = f64::from_bits(0x3CA1A62633145C07);
        let hx = high(x);
        let lx = low(x);
        let ix = hx & 0x7FFFFFFF;
        let hy = high(y);
        let ly = low(y);
        let iy = hy & 0x7FFFFFFF;
        if ((ix as u32 | ((lx | lx.wrapping_neg()) >> 31)) > 0x7FF00000)
            || ((iy as u32 | ((ly | ly.wrapping_neg()) >> 31)) > 0x7FF00000)
        {
            return x + y;
        }
        if (hx.wrapping_sub(0x3FF00000) as u32 | lx) == 0 {
            return atan(y);
        }
        let mut m = ((hy >> 31) & 1) | ((hx >> 30) & 2);
        if (iy as u32 | ly) == 0 {
            match m {
                0 | 1 => return y,
                2 => return pi + tiny,
                _ => return -pi - tiny,
            }
        }
        if (ix as u32 | lx) == 0 {
            return if hy < 0 {
                -pi_o_2 - tiny
            } else {
                pi_o_2 + tiny
            };
        }
        if ix == 0x7FF00000 {
            if iy == 0x7FF00000 {
                return match m {
                    0 => pi_o_4 + tiny,
                    1 => -pi_o_4 - tiny,
                    2 => 3.0 * pi_o_4 + tiny,
                    _ => -3.0 * pi_o_4 - tiny,
                };
            }
            return match m {
                0 => 0.0,
                1 => -0.0,
                2 => pi + tiny,
                _ => -pi - tiny,
            };
        }
        if iy == 0x7FF00000 {
            return if hy < 0 {
                -pi_o_2 - tiny
            } else {
                pi_o_2 + tiny
            };
        }
        let k = (iy - ix) >> 20;
        let z;
        if k > 60 {
            z = pi_o_2 + 0.5 * pi_lo;
            m &= 1;
        } else if hx < 0 && k < -60 {
            z = 0.0;
        } else {
            z = atan((y / x).abs());
        }
        match m {
            0 => z,
            1 => -z,
            2 => pi - (z - pi_lo),
            _ => (z - pi_lo) - pi,
        }
    }

    // @end-helper
    // @helper math_exp
    pub(super) fn exp(mut x: f64) -> f64 {
        let half = [0.5, -0.5];
        let o_threshold = f64::from_bits(0x40862E42FEFA39EF);
        let u_threshold = f64::from_bits(0xC0874910D52D3051);
        let ln2_hi = [
            f64::from_bits(0x3FE62E42FEE00000),
            f64::from_bits(0xBFE62E42FEE00000),
        ];
        let ln2_lo = [
            f64::from_bits(0x3DEA39EF35793C76),
            f64::from_bits(0xBDEA39EF35793C76),
        ];
        let invln2 = f64::from_bits(0x3FF71547652B82FE);
        let p1 = f64::from_bits(0x3FC555555555553E);
        let p2 = f64::from_bits(0xBF66C16C16BEBD93);
        let p3 = f64::from_bits(0x3F11566AAF25DE2C);
        let p4 = f64::from_bits(0xBEBBBD41C5D26BF1);
        let p5 = f64::from_bits(0x3E66376972BEA4D0);
        let e = 2.718281828459045;
        let huge = 1.0e+300;
        let twom1000 = f64::from_bits(0x0170000000000000);
        let two1023 = 8.988465674311579539e307;
        let mut hi = 0.0;
        let mut lo = 0.0;
        let mut k: i32 = 0;
        let mut hx = high(x) as u32;
        let xsb = ((hx >> 31) & 1) as usize;
        hx &= 0x7FFFFFFF;
        if hx >= 0x40862E42 {
            if hx >= 0x7FF00000 {
                if ((hx & 0xFFFFF) | low(x)) != 0 {
                    return x + x;
                }
                return if xsb == 0 { x } else { 0.0 };
            }
            if x > o_threshold {
                return huge * huge;
            }
            if x < u_threshold {
                return twom1000 * twom1000;
            }
        }
        if hx > 0x3FD62E42 {
            if hx < 0x3FF0A2B2 {
                if x == 1.0 {
                    return e;
                }
                hi = x - ln2_hi[xsb];
                lo = ln2_lo[xsb];
                k = 1 - xsb as i32 - xsb as i32;
            } else {
                k = (invln2 * x + half[xsb]) as i32;
                let t = k as f64;
                hi = x - t * ln2_hi[0];
                lo = t * ln2_lo[0];
            }
            x = hi - lo;
        } else if hx < 0x3E300000 {
            if huge + x > 1.0 {
                return 1.0 + x;
            }
        } else {
            k = 0;
        }
        let t = x * x;
        let twopk = if k >= -1021 {
            words(0x3FF00000 + ((k as u32) << 20) as i32, 0)
        } else {
            words(0x3FF00000 + (((k + 1000) as u32) << 20) as i32, 0)
        };
        let c = x - t * (p1 + t * (p2 + t * (p3 + t * (p4 + t * p5))));
        if k == 0 {
            return 1.0 - ((x * c) / (c - 2.0) - x);
        }
        let y = 1.0 - ((lo - (x * c) / (2.0 - c)) - hi);
        if k >= -1021 {
            if k == 1024 {
                return y * 2.0 * two1023;
            }
            return y * twopk;
        }
        y * twopk * twom1000
    }

    // @end-helper
    // @helper math_expm1
    pub(super) fn expm1(mut x: f64) -> f64 {
        let tiny = 1.0e-300;
        let o_threshold = f64::from_bits(0x40862E42FEFA39EF);
        let ln2_hi = f64::from_bits(0x3FE62E42FEE00000);
        let ln2_lo = f64::from_bits(0x3DEA39EF35793C76);
        let invln2 = f64::from_bits(0x3FF71547652B82FE);
        let q1 = f64::from_bits(0xBFA11111111110F4);
        let q2 = f64::from_bits(0x3F5A01A019FE5585);
        let q3 = f64::from_bits(0xBF14CE199EAADBB7);
        let q4 = f64::from_bits(0x3ED0CFCA86E65239);
        let q5 = f64::from_bits(0xBE8AFDB76E09C32D);
        let huge = 1.0e+300;
        let mut hx = high(x) as u32;
        let xsb = hx & 0x80000000;
        hx &= 0x7FFFFFFF;
        if hx >= 0x4043687A {
            if hx >= 0x40862E42 {
                if hx >= 0x7FF00000 {
                    if ((hx & 0xFFFFF) | low(x)) != 0 {
                        return x + x;
                    }
                    return if xsb == 0 { x } else { -1.0 };
                }
                if x > o_threshold {
                    return huge * huge;
                }
            }
            if xsb != 0 && x + tiny < 0.0 {
                return tiny - 1.0;
            }
        }
        let k: i32;
        let mut c = 0.0;
        if hx > 0x3FD62E42 {
            let hi;
            let lo;
            if hx < 0x3FF0A2B2 {
                if xsb == 0 {
                    hi = x - ln2_hi;
                    lo = ln2_lo;
                    k = 1;
                } else {
                    hi = x + ln2_hi;
                    lo = -ln2_lo;
                    k = -1;
                }
            } else {
                k = (invln2 * x + if xsb == 0 { 0.5 } else { -0.5 }) as i32;
                let t = k as f64;
                hi = x - t * ln2_hi;
                lo = t * ln2_lo;
            }
            x = hi - lo;
            c = (hi - x) - lo;
        } else if hx < 0x3C900000 {
            let t = huge + x;
            return x - (t - (huge + x));
        } else {
            k = 0;
        }
        let hfx = 0.5 * x;
        let hxs = x * hfx;
        let r1 = 1.0 + hxs * (q1 + hxs * (q2 + hxs * (q3 + hxs * (q4 + hxs * q5))));
        let t = 3.0 - r1 * hfx;
        let mut e = hxs * ((r1 - t) / (6.0 - x * t));
        if k == 0 {
            return x - (x * e - hxs);
        }
        let twopk = words(0x3FF00000 + ((k as u32) << 20) as i32, 0);
        e = x * (e - c) - c;
        e -= hxs;
        if k == -1 {
            return 0.5 * (x - e) - 0.5;
        }
        if k == 1 {
            if x < -0.25 {
                return -2.0 * (e - (x + 0.5));
            }
            return 1.0 + 2.0 * (x - e);
        }
        if k <= -2 || k > 56 {
            let mut y = 1.0 - (e - x);
            if k == 1024 {
                y = y * 2.0 * 8.98846567431158e+307;
            } else {
                y *= twopk;
            }
            return y - 1.0;
        }
        let mut y;
        if k < 20 {
            let t = with_high(1.0, 0x3FF00000 - (0x200000 >> k));
            y = t - (e - x);
            y *= twopk;
        } else {
            let t = with_high(1.0, (0x3FF - k) << 20);
            y = x - (e + t);
            y += 1.0;
            y *= twopk;
        }
        y
    }

    // @end-helper
    // @helper math_log
    pub(super) fn log(mut x: f64) -> f64 {
        let ln2_hi = f64::from_bits(0x3FE62E42FEE00000);
        let ln2_lo = f64::from_bits(0x3DEA39EF35793C76);
        let two54 = f64::from_bits(0x4350000000000000);
        let lg1 = f64::from_bits(0x3FE5555555555593);
        let lg2 = f64::from_bits(0x3FD999999997FA04);
        let lg3 = f64::from_bits(0x3FD2492494229359);
        let lg4 = f64::from_bits(0x3FCC71C51D8E78AF);
        let lg5 = f64::from_bits(0x3FC7466496CB03DE);
        let lg6 = f64::from_bits(0x3FC39A09D078C69F);
        let lg7 = f64::from_bits(0x3FC2F112DF3E5244);
        let mut hx = high(x);
        let lx = low(x);
        let mut k: i32 = 0;
        if hx < 0x00100000 {
            if ((hx & 0x7FFFFFFF) as u32 | lx) == 0 {
                return f64::NEG_INFINITY;
            }
            if hx < 0 {
                return f64::NAN;
            }
            k -= 54;
            x *= two54;
            hx = high(x);
        }
        if hx >= 0x7FF00000 {
            return x + x;
        }
        k += (hx >> 20) - 1023;
        hx &= 0x000FFFFF;
        let mut i = (hx + 0x95F64) & 0x100000;
        x = with_high(x, hx | (i ^ 0x3FF00000));
        k += i >> 20;
        let f = x - 1.0;
        if (0x000FFFFF & (2 + hx)) < 3 {
            if f == 0.0 {
                if k == 0 {
                    return 0.0;
                }
                let dk = k as f64;
                return dk * ln2_hi + dk * ln2_lo;
            }
            let r = f * f * (0.5 - 0.33333333333333333 * f);
            if k == 0 {
                return f - r;
            }
            let dk = k as f64;
            return dk * ln2_hi - ((r - dk * ln2_lo) - f);
        }
        let s = f / (2.0 + f);
        let dk = k as f64;
        let z = s * s;
        i = hx - 0x6147A;
        let w = z * z;
        let j = 0x6B851 - hx;
        let t1 = w * (lg2 + w * (lg4 + w * lg6));
        let t2 = z * (lg1 + w * (lg3 + w * (lg5 + w * lg7)));
        i |= j;
        let r = t2 + t1;
        if i > 0 {
            let hfsq = 0.5 * f * f;
            if k == 0 {
                return f - (hfsq - s * (hfsq + r));
            }
            return dk * ln2_hi - ((hfsq - (s * (hfsq + r) + dk * ln2_lo)) - f);
        }
        if k == 0 {
            return f - s * (f - r);
        }
        dk * ln2_hi - ((s * (f - r) - dk * ln2_lo) - f)
    }

    // @end-helper
    // @helper math_log1p
    pub(super) fn log1p(x: f64) -> f64 {
        let ln2_hi = f64::from_bits(0x3FE62E42FEE00000);
        let ln2_lo = f64::from_bits(0x3DEA39EF35793C76);
        let two54 = f64::from_bits(0x4350000000000000);
        let lp = [
            f64::from_bits(0x3FE5555555555593),
            f64::from_bits(0x3FD999999997FA04),
            f64::from_bits(0x3FD2492494229359),
            f64::from_bits(0x3FCC71C51D8E78AF),
            f64::from_bits(0x3FC7466496CB03DE),
            f64::from_bits(0x3FC39A09D078C69F),
            f64::from_bits(0x3FC2F112DF3E5244),
        ];
        let hx = high(x);
        let ax = hx & 0x7FFFFFFF;
        let mut k: i32 = 1;
        let mut f = 0.0;
        let mut hu: i32 = 0;
        let mut c = 0.0;
        if hx < 0x3FDA827A {
            if ax >= 0x3FF00000 {
                if x == -1.0 {
                    return f64::NEG_INFINITY;
                }
                return f64::NAN;
            }
            if ax < 0x3E200000 {
                if two54 + x > 0.0 && ax < 0x3C900000 {
                    return x;
                }
                return x - x * x * 0.5;
            }
            if hx > 0 || hx <= 0xBFD2BEC4u32 as i32 {
                k = 0;
                f = x;
                hu = 1;
            }
        }
        if hx >= 0x7FF00000 {
            return x + x;
        }
        if k != 0 {
            let mut u;
            if hx < 0x43400000 {
                u = 1.0 + x;
                hu = high(u);
                k = (hu >> 20) - 1023;
                c = if k > 0 { 1.0 - (u - x) } else { x - (u - 1.0) };
                c /= u;
            } else {
                u = x;
                hu = high(u);
                k = (hu >> 20) - 1023;
                c = 0.0;
            }
            hu &= 0x000FFFFF;
            if hu < 0x6A09E {
                u = with_high(u, hu | 0x3FF00000);
            } else {
                k += 1;
                u = with_high(u, hu | 0x3FE00000);
                hu = (0x00100000 - hu) >> 2;
            }
            f = u - 1.0;
        }
        let hfsq = 0.5 * f * f;
        let kf = k as f64;
        if hu == 0 {
            if f == 0.0 {
                if k == 0 {
                    return 0.0;
                }
                c += kf * ln2_lo;
                return kf * ln2_hi + c;
            }
            let r = hfsq * (1.0 - 0.66666666666666666 * f);
            if k == 0 {
                return f - r;
            }
            return kf * ln2_hi - ((r - (kf * ln2_lo + c)) - f);
        }
        let s = f / (2.0 + f);
        let z = s * s;
        let r = z
            * (lp[0]
                + z * (lp[1] + z * (lp[2] + z * (lp[3] + z * (lp[4] + z * (lp[5] + z * lp[6]))))));
        if k == 0 {
            return f - (hfsq - s * (hfsq + r));
        }
        kf * ln2_hi - ((hfsq - (s * (hfsq + r) + (kf * ln2_lo + c))) - f)
    }

    // @end-helper
    // @helper math_log2
    pub(super) fn log2(mut x: f64) -> f64 {
        let two54 = f64::from_bits(0x4350000000000000);
        let ivln2hi = f64::from_bits(0x3FF7154765200000);
        let ivln2lo = f64::from_bits(0x3DE705FC2EEFA200);
        let lg1 = f64::from_bits(0x3FE5555555555593);
        let lg2 = f64::from_bits(0x3FD999999997FA04);
        let lg3 = f64::from_bits(0x3FD2492494229359);
        let lg4 = f64::from_bits(0x3FCC71C51D8E78AF);
        let lg5 = f64::from_bits(0x3FC7466496CB03DE);
        let lg6 = f64::from_bits(0x3FC39A09D078C69F);
        let lg7 = f64::from_bits(0x3FC2F112DF3E5244);
        let mut hx = high(x);
        let lx = low(x);
        let mut k: i32 = 0;
        if hx < 0x00100000 {
            if ((hx & 0x7FFFFFFF) as u32 | lx) == 0 {
                return f64::NEG_INFINITY;
            }
            if hx < 0 {
                return f64::NAN;
            }
            k -= 54;
            x *= two54;
            hx = high(x);
        }
        if hx >= 0x7FF00000 {
            return x + x;
        }
        if hx == 0x3FF00000 && lx == 0 {
            return 0.0;
        }
        k += (hx >> 20) - 1023;
        hx &= 0x000FFFFF;
        let i = (hx + 0x95F64) & 0x100000;
        x = with_high(x, hx | (i ^ 0x3FF00000));
        k += i >> 20;
        let y = k as f64;
        let f = x - 1.0;
        let hfsq = 0.5 * f * f;
        // k_log1p(f)
        let s = f / (2.0 + f);
        let z = s * s;
        let w = z * z;
        let t1 = w * (lg2 + w * (lg4 + w * lg6));
        let t2 = z * (lg1 + w * (lg3 + w * (lg5 + w * lg7)));
        let r = s * (hfsq + (t2 + t1));
        let hi = with_low(f - hfsq, 0);
        let lo = (f - hi) - hfsq + r;
        let mut val_hi = hi * ivln2hi;
        let mut val_lo = (lo + hi) * ivln2lo + lo * ivln2hi;
        let w = y + val_hi;
        val_lo += (y - w) + val_hi;
        val_hi = w;
        val_lo + val_hi
    }

    // @end-helper
    // @helper math_log10
    pub(super) fn log10(mut x: f64) -> f64 {
        let two54 = f64::from_bits(0x4350000000000000);
        let ivln10 = 4.34294481903251816668e-01;
        let log10_2hi = f64::from_bits(0x3FD34413509F6000);
        let log10_2lo = f64::from_bits(0x3D59FEF311F12B36);
        let mut hx = high(x);
        let mut lx = low(x);
        let mut k: i32 = 0;
        if hx < 0x00100000 {
            if ((hx & 0x7FFFFFFF) as u32 | lx) == 0 {
                return f64::NEG_INFINITY;
            }
            if hx < 0 {
                return f64::NAN;
            }
            k -= 54;
            x *= two54;
            hx = high(x);
            lx = low(x);
        }
        if hx >= 0x7FF00000 {
            return x + x;
        }
        if hx == 0x3FF00000 && lx == 0 {
            return 0.0;
        }
        k += (hx >> 20) - 1023;
        let i = ((k as u32) & 0x80000000) >> 31;
        hx = (hx & 0x000FFFFF) | ((0x3FF - i as i32) << 20);
        let y = (k + i as i32) as f64;
        x = words(hx, lx);
        let z = y * log10_2lo + ivln10 * log(x);
        z + y * log10_2hi
    }

    // @end-helper
    // @helper math_sinh
    pub(super) fn sinh(x: f64) -> f64 {
        let ksinh_overflow = 710.4758600739439;
        let two_m28 = 3.725290298461914e-9;
        let log_maxd = 709.7822265625;
        let shuge = 1.0e307;
        let h = if x < 0.0 { -0.5 } else { 0.5 };
        let ax = x.abs();
        if ax < 22.0 {
            if ax < two_m28 {
                return x;
            }
            let t = expm1(ax);
            if ax < 1.0 {
                return h * (2.0 * t - t * t / (t + 1.0));
            }
            return h * (t + t / (t + 1.0));
        }
        if ax < log_maxd {
            return h * exp(ax);
        }
        if ax <= ksinh_overflow {
            let w = exp(0.5 * ax);
            let t = h * w;
            return t * w;
        }
        x * shuge
    }

    // @end-helper
    // @helper math_cosh
    pub(super) fn cosh(x: f64) -> f64 {
        let kcosh_overflow = 710.4758600739439;
        let half = 0.5;
        let huge = 1.0e+300;
        let ix = high(x) & 0x7FFFFFFF;
        if ix < 0x3FD62E43 {
            let t = expm1(x.abs());
            let w = 1.0 + t;
            if ix < 0x3C800000 {
                return w;
            }
            return 1.0 + (t * t) / (w + w);
        }
        if ix < 0x40360000 {
            let t = exp(x.abs());
            return half * t + half / t;
        }
        if ix < 0x40862E42 {
            return half * exp(x.abs());
        }
        if x.abs() <= kcosh_overflow {
            let w = exp(half * x.abs());
            let t = half * w;
            return t * w;
        }
        if ix >= 0x7FF00000 {
            return x * x;
        }
        huge * huge
    }

    // @end-helper
    // @helper math_tanh
    pub(super) fn tanh(x: f64) -> f64 {
        let tiny = 1.0e-300;
        let huge = 1.0e300;
        let jx = high(x);
        let ix = jx & 0x7FFFFFFF;
        if ix >= 0x7FF00000 {
            if jx >= 0 {
                return 1.0 / x + 1.0;
            }
            return 1.0 / x - 1.0;
        }
        let z;
        if ix < 0x40360000 {
            if ix < 0x3E300000 && huge + x > 1.0 {
                return x;
            }
            if ix >= 0x3FF00000 {
                let t = expm1(2.0 * x.abs());
                z = 1.0 - 2.0 / (t + 2.0);
            } else {
                let t = expm1(-2.0 * x.abs());
                z = -t / (t + 2.0);
            }
        } else {
            z = 1.0 - tiny;
        }
        if jx >= 0 { z } else { -z }
    }

    // @end-helper
    // @helper math_asinh
    pub(super) fn asinh(x: f64) -> f64 {
        let ln2 = f64::from_bits(0x3FE62E42FEFA39EF);
        let huge = 1.0e+300;
        let hx = high(x);
        let ix = hx & 0x7FFFFFFF;
        if ix >= 0x7FF00000 {
            return x + x;
        }
        if ix < 0x3E300000 && huge + x > 1.0 {
            return x;
        }
        let w;
        if ix > 0x41B00000 {
            w = log(x.abs()) + ln2;
        } else if ix > 0x40000000 {
            let t = x.abs();
            w = log(2.0 * t + 1.0 / ((x * x + 1.0).sqrt() + t));
        } else {
            let t = x * x;
            w = log1p(x.abs() + t / (1.0 + (1.0 + t).sqrt()));
        }
        if hx > 0 { w } else { -w }
    }

    // @end-helper
    // @helper math_acosh
    pub(super) fn acosh(x: f64) -> f64 {
        let ln2 = f64::from_bits(0x3FE62E42FEFA39EF);
        let hx = high(x);
        let lx = low(x);
        if hx < 0x3FF00000 {
            f64::NAN
        } else if hx >= 0x41B00000 {
            if hx >= 0x7FF00000 {
                x + x
            } else {
                log(x) + ln2
            }
        } else if ((hx - 0x3FF00000) as u32 | lx) == 0 {
            0.0
        } else if hx > 0x40000000 {
            let t = x * x;
            log(2.0 * x - 1.0 / (x + (t - 1.0).sqrt()))
        } else {
            let t = x - 1.0;
            log1p(t + (2.0 * t + t * t).sqrt())
        }
    }

    // @end-helper
    // @helper math_atanh
    pub(super) fn atanh(mut x: f64) -> f64 {
        let huge = 1e300;
        let hx = high(x);
        let lx = low(x);
        let ix = hx & 0x7FFFFFFF;
        if (ix as u32 | ((lx | lx.wrapping_neg()) >> 31)) > 0x3FF00000 {
            return f64::NAN;
        }
        if ix == 0x3FF00000 {
            return if x > 0.0 {
                f64::INFINITY
            } else {
                f64::NEG_INFINITY
            };
        }
        if ix < 0x3E300000 && (huge + x) > 0.0 {
            return x;
        }
        x = with_high(x, ix);
        let t = if ix < 0x3FE00000 {
            let t = x + x;
            0.5 * log1p(t + t * x / (1.0 - x))
        } else {
            0.5 * log1p((x + x) / (1.0 - x))
        };
        if hx >= 0 { t } else { -t }
    }

    // @end-helper
    // @helper math_hypot
    /// `Math.hypot`, as V8's builtin computes it: infinities win over NaN, then the values are
    /// scaled by the largest magnitude and their squares summed with Kahan compensation.
    pub(super) fn hypot(values: &[f64]) -> f64 {
        let mut one_is_nan = false;
        let mut max: f64 = 0.0;
        for value in values {
            if value.is_nan() {
                one_is_nan = true;
            } else if value.abs() > max {
                max = value.abs();
            }
        }
        if max == f64::INFINITY {
            return f64::INFINITY;
        }
        if one_is_nan {
            return f64::NAN;
        }
        if max == 0.0 {
            return 0.0;
        }
        let mut sum = 0.0;
        let mut compensation = 0.0;
        for value in values {
            let n = value.abs() / max;
            let summand = n * n - compensation;
            let preliminary = sum + summand;
            compensation = (preliminary - sum) - summand;
            sum = preliminary;
        }
        sum.sqrt() * max
    }

    // @end-helper
    // @helper math_sin_cos
    fn kernel_sin(x: f64, y: f64, iy: i32) -> f64 {
        let half = 0.5;
        let s1 = f64::from_bits(0xBFC5555555555549);
        let s2 = f64::from_bits(0x3F8111111110F8A6);
        let s3 = f64::from_bits(0xBF2A01A019C161D5);
        let s4 = f64::from_bits(0x3EC71DE357B1FE7D);
        let s5 = f64::from_bits(0xBE5AE5E68A2B9CEB);
        let s6 = f64::from_bits(0x3DE5D93A5ACFD57C);
        let ix = high(x) & 0x7FFFFFFF;
        if ix < 0x3E400000 && (x as i32) == 0 {
            return x;
        }
        let z = x * x;
        let v = z * x;
        let r = s2 + z * (s3 + z * (s4 + z * (s5 + z * s6)));
        if iy == 0 {
            x + v * (s1 + z * r)
        } else {
            x - ((z * (half * y - v * r) - y) - v * s1)
        }
    }

    fn kernel_cos(x: f64, y: f64) -> f64 {
        let c1 = f64::from_bits(0x3FA555555555554C);
        let c2 = f64::from_bits(0xBF56C16C16C15177);
        let c3 = f64::from_bits(0x3EFA01A019CB1590);
        let c4 = f64::from_bits(0xBE927E4F809C52AD);
        let c5 = f64::from_bits(0x3E21EE9EBDB4B1C4);
        let c6 = f64::from_bits(0xBDA8FAE9BE8838D4);
        let ix = high(x) & 0x7FFFFFFF;
        if ix < 0x3E400000 && (x as i32) == 0 {
            return 1.0;
        }
        let z = x * x;
        let r = z * (c1 + z * (c2 + z * (c3 + z * (c4 + z * (c5 + z * c6)))));
        if ix < 0x3FD33333 {
            return 1.0 - (0.5 * z - (z * r - x * y));
        }
        let qx = if ix > 0x3FE90000 {
            0.28125
        } else {
            words(ix - 0x00200000, 0)
        };
        let iz = 0.5 * z - qx;
        let a = 1.0 - qx;
        a - (iz - (z * r - x * y))
    }

    pub(super) fn sin(x: f64) -> f64 {
        let ix = high(x) & 0x7FFFFFFF;
        if ix <= 0x3FE921FB {
            return kernel_sin(x, 0.0, 0);
        }
        if ix >= 0x7FF00000 {
            return x - x;
        }
        let (n, y0, y1) = rem_pio2(x);
        match n & 3 {
            0 => kernel_sin(y0, y1, 1),
            1 => kernel_cos(y0, y1),
            2 => -kernel_sin(y0, y1, 1),
            _ => -kernel_cos(y0, y1),
        }
    }

    pub(super) fn cos(x: f64) -> f64 {
        let ix = high(x) & 0x7FFFFFFF;
        if ix <= 0x3FE921FB {
            return kernel_cos(x, 0.0);
        }
        if ix >= 0x7FF00000 {
            return x - x;
        }
        let (n, y0, y1) = rem_pio2(x);
        match n & 3 {
            0 => kernel_cos(y0, y1),
            1 => -kernel_sin(y0, y1, 1),
            2 => -kernel_cos(y0, y1),
            _ => kernel_sin(y0, y1, 1),
        }
    }
    // @end-helper

    // @helper math_cbrt
    /// `Math.cbrt`: V8's port of FreeBSD's s_cbrt.c (src/base/ieee754.cc).
    pub(super) fn cbrt(x: f64) -> f64 {
        const B1: u32 = 715094163;
        const B2: u32 = 696219795;
        let p0 = f64::from_bits(0x3ffe03e60f61e692);
        let p1 = f64::from_bits(0xbffe28e092f02420);
        let p2 = f64::from_bits(0x3ff9f1604a49d6c2);
        let p3 = f64::from_bits(0xbfe844cbbee751d9);
        let p4 = f64::from_bits(0x3fc2b000d4e4edd7);
        let mut hx = high(x) as u32;
        let lx = low(x);
        let sign = hx & 0x80000000;
        hx ^= sign;
        if hx >= 0x7ff00000 {
            return x + x;
        }
        let mut t: f64;
        if hx < 0x00100000 {
            if (hx | lx) == 0 {
                return x;
            }
            t = words(0x43500000, 0);
            t *= x;
            let high_t = high(t) as u32;
            t = words((sign | ((high_t & 0x7fffffff) / 3 + B2)) as i32, 0);
        } else {
            t = words((sign | (hx / 3 + B1)) as i32, 0);
        }
        let mut r = (t * t) * (t / x);
        t = t * ((p0 + r * (p1 + r * p2)) + ((r * r) * r) * (p3 + r * p4));
        t = f64::from_bits((t.to_bits().wrapping_add(0x80000000)) & 0xffffffffc0000000);
        let s = t * t;
        r = x / s;
        let w = t + t;
        r = (r - t) / (w + r);
        t + t * r
    }
    // @end-helper

    // @helper math_uint32
    /// ECMAScript ToUint32.
    fn uint32(x: f64) -> u32 {
        if !x.is_finite() {
            return 0;
        }
        x.trunc().rem_euclid(4294967296.0) as u32
    }
    // @end-helper

    // @helper math_clz32
    pub(super) fn clz32(x: f64) -> f64 {
        f64::from(uint32(x).leading_zeros())
    }
    // @end-helper

    // @helper math_imul
    pub(super) fn imul(a: f64, b: f64) -> f64 {
        f64::from((uint32(a) as i32).wrapping_mul(uint32(b) as i32))
    }
    // @end-helper

    // @helper math_fround
    /// `Math.fround`: the nearest single-precision value (ties to even), as a double.
    pub(super) fn fround(x: f64) -> f64 {
        f64::from(x as f32)
    }
    // @end-helper

    // @helper math_f16round
    /// Round directly to binary16. Going through f32 can round twice near a midpoint.
    pub(super) fn f16round(x: f64) -> f64 {
        if x.abs() >= 65520.0 {
            return f64::INFINITY.copysign(x);
        }
        if x.is_nan() {
            return x;
        }
        // Ten fraction bits, with a fixed 2^-24 spacing below the first normal (2^-14).
        let exponent = (x.abs().to_bits() >> 52).max(1023 - 14);
        let step = f64::from_bits((exponent - 10) << 52);
        (x / step).round_ties_even() * step
    }
    // @end-helper

    // @helper math_random
    // Math.random as V8 13.6 computes it (src/numbers/math-random.cc): xorshift128+, whose
    // new first state word's high 53 bits divided by 2**53 give a double in [0, 1). V8 seeds
    // both words from one 64-bit seed through MurmurHash3; this takes the seed from std's
    // randomly keyed hasher and the clock, once per thread, so the sequence differs from
    // Node's (as it does between Node runs).
    pub(super) fn random() -> f64 {
        use std::hash::{BuildHasher, Hasher};
        fn murmur(mut h: u64) -> u64 {
            h ^= h >> 33;
            h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
            h ^= h >> 33;
            h = h.wrapping_mul(0xC4CE_B9FE_1A85_EC53);
            h ^ (h >> 33)
        }
        fn seed() -> (u64, u64) {
            let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
            // `wasm32` has neither a clock nor random hash keys: the host's `Math.random`.
            #[cfg(target_arch = "wasm32")]
            let nanos = super::__tsr_js::seed();
            #[cfg(not(target_arch = "wasm32"))]
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |elapsed| elapsed.as_nanos());
            hasher.write_u128(nanos);
            let seed = hasher.finish();
            (murmur(seed), murmur(!seed))
        }
        thread_local! {
            static STATE: std::cell::Cell<(u64, u64)> = std::cell::Cell::new(seed());
        }
        STATE.with(|state| {
            let (state0, state1) = state.get();
            let mut s1 = state0;
            let s0 = state1;
            s1 ^= s1 << 23;
            s1 ^= s1 >> 17;
            s1 ^= s0;
            s1 ^= s0 >> 26;
            state.set((s0, s1));
            (s0 >> 11) as f64 / 9_007_199_254_740_992.0
        })
    }
    // @end-helper
}
