//! The native AVI reader of the evaluation programs: one numbered-AVI
//! recording directory (`0.avi`, `1.avi`, ...) as a single 8-bit frame stream.

use calab_cala::avi::{idx1_payload_len, AviHeader};
use calab_cala::preprocess::Dims;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// One AVI file and its parsed header and frame index.
pub struct Avi {
    pub file: File,
    pub header: AviHeader,
}

impl Avi {
    /// Parse the header and the frame index: the OpenDML standard indexes of a file over 1 GB, else
    /// `idx1` (panics on an unreadable file).
    pub fn open(path: &Path) -> Avi {
        let mut file = File::open(path).unwrap_or_else(|e| panic!("{path:?}: {e}"));
        let size = file.metadata().unwrap().len();
        let mut prefix = vec![0u8; (64 * 1024).min(size as usize)];
        file.read_exact(&mut prefix).unwrap();
        let layout = AviHeader::parse_header(&prefix).expect("AVI header");
        if !layout.super_index.is_empty() {
            let (mut chunks, mut lens) = (Vec::new(), Vec::new());
            for &(offset, len) in &layout.super_index {
                let mut b = vec![0u8; len as usize];
                file.seek(SeekFrom::Start(offset)).unwrap();
                file.read_exact(&mut b).unwrap();
                chunks.extend(b);
                lens.push(len);
            }
            let header =
                AviHeader::parse_opendml(&prefix, &chunks, &lens, size).expect("AVI OpenDML index");
            return Avi { file, header };
        }
        let mut idx1 = None;
        if layout.info.movi_end > 0 && layout.info.movi_end + 8 <= size {
            let mut hdr = [0u8; 8];
            file.seek(SeekFrom::Start(layout.info.movi_end)).unwrap();
            file.read_exact(&mut hdr).unwrap();
            if let Ok(len) = idx1_payload_len(&hdr) {
                let mut payload = vec![0u8; len as usize];
                file.read_exact(&mut payload).unwrap();
                idx1 = Some(payload);
            }
        }
        let header = AviHeader::parse_with_size(&prefix, idx1.as_deref(), size).expect("AVI index");
        Avi { file, header }
    }

    /// Append frames `start..start + count` to `out`.
    pub fn read(&mut self, start: u32, count: u32, out: &mut Vec<u8>) {
        let px = self.header.pixel_bytes();
        let mut s = start;
        while s < start + count {
            let run = self.header.contiguous_run(s, start + count - s).max(1);
            let (a, b) = self.header.span_range(s, run).unwrap();
            let mut span = vec![0u8; (b - a) as usize];
            self.file.seek(SeekFrom::Start(a)).unwrap();
            self.file.read_exact(&mut span).unwrap();
            let o = out.len();
            out.resize(o + run as usize * px, 0);
            self.header
                .decode_span_into(&span, run, &mut out[o..])
                .unwrap();
            s += run;
        }
    }
}

/// The numbered AVIs of a recording directory as one frame stream.
pub struct Recording {
    pub files: Vec<Avi>,
    pub starts: Vec<u32>,
    pub dims: Dims,
    pub total: u32,
    /// Frames are binned `bin` × `bin` (1 = as recorded); `dims` is binned.
    pub bin: usize,
    pub raw_dims: Dims,
    /// Frames skipped at the start ([`Recording::skip`]): frame 0 of
    /// [`Recording::read`] is file frame `offset`.
    pub offset: u32,
    /// Synthetic hot pixels added to every frame read ([`Recording::inject_hot`]):
    /// (pixel of the binned frame, excess in grey levels).
    pub hot: Vec<(u32, f32)>,
}

impl Recording {
    /// Open `dir`, binning frames `bin` x `bin` (1 = as recorded).
    pub fn open(dir: &Path, bin: usize) -> Recording {
        assert!(bin >= 1, "--bin must be at least 1");
        let mut files = Vec::new();
        for i in 0.. {
            let p = dir.join(format!("{i}.avi"));
            if !p.exists() {
                break;
            }
            files.push(Avi::open(&p));
        }
        assert!(!files.is_empty(), "no 0.avi in {dir:?}");
        let mut starts = Vec::new();
        let mut total = 0;
        for f in &files {
            starts.push(total);
            total += f.header.frame_count();
        }
        let info = files[0].header.info();
        let raw_dims = Dims::new(info.width as usize, info.height as usize).unwrap();
        let dims = Dims::new(raw_dims.width / bin, raw_dims.height / bin).unwrap();
        Recording {
            files,
            starts,
            dims,
            total,
            bin,
            raw_dims,
            offset: 0,
            hot: Vec::new(),
        }
    }

    /// Add `n` synthetic hot pixels to every frame [`Recording::read`]
    /// returns: constant excesses of `level` × 1, 2, 4 and 8 grey levels in
    /// turn, at pixels drawn from a fixed sequence at least 3 px inside the
    /// frame, with a per-frame dither so the u8 rounding keeps fractions.
    pub fn inject_hot(&mut self, n: usize, level: f32) {
        let (w, h) = (self.dims.width as u64, self.dims.height as u64);
        let mut st = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = move || {
            st = st
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            st >> 33
        };
        self.hot = (0..n)
            .map(|j| {
                let (y, x) = (3 + next() % (h - 6), 3 + next() % (w - 6));
                ((y * w + x) as u32, level * f32::from(1u8 << (j % 4)))
            })
            .collect();
    }

    fn add_hot(&self, frames: &mut [u8], first: u32) {
        for (t, f) in frames.chunks_exact_mut(self.dims.pixels()).enumerate() {
            let mut hsh = (first + t as u32).wrapping_mul(2654435761) | 1;
            for &(i, e) in &self.hot {
                hsh ^= hsh << 13;
                hsh ^= hsh >> 17;
                hsh ^= hsh << 5;
                let dith = (hsh >> 8) as f32 / (1u32 << 24) as f32;
                let v = &mut f[i as usize];
                *v = (f32::from(*v) + e + dith).floor().clamp(0.0, 255.0) as u8;
            }
        }
    }

    /// Start the recording `n` frames later: every later read and `total`
    /// count from file frame `offset + n` (a session cut from a longer file).
    pub fn skip(&mut self, n: u32) {
        assert!(n < self.total, "cannot skip {n} of {} frames", self.total);
        self.offset += n;
        self.total -= n;
    }

    /// Panic unless the video is 8-bit (for programs that read it as such).
    pub fn assert_8bit(&self) {
        let info = self.files[0].header.info();
        assert_eq!(info.bit_depth, 8, "this evaluation reads 8-bit video");
    }

    /// Frames `start..start + count` as one buffer (binned by `bin`).
    pub fn read(&mut self, start: u32, count: u32) -> Vec<u8> {
        let start = start + self.offset;
        let mut out = Vec::with_capacity(count as usize * self.raw_dims.pixels());
        let mut s = start;
        while s < start + count {
            let k = self.starts.partition_point(|&x| x <= s) - 1;
            let local = s - self.starts[k];
            let n = (self.files[k].header.frame_count() - local).min(start + count - s);
            self.files[k].read(local, n, &mut out);
            s += n;
        }
        if self.bin == 1 {
            if !self.hot.is_empty() {
                self.add_hot(&mut out, start);
            }
            return out;
        }
        // The engine's binning (`preprocess::binning`), the app's arithmetic.
        let mut binned = vec![0u8; count as usize * self.dims.pixels()];
        calab_cala::preprocess::binning::bin_frames(
            &out,
            self.raw_dims.width,
            self.raw_dims.height,
            self.bin,
            &mut binned,
        )
        .expect("whole frames bin");
        if !self.hot.is_empty() {
            self.add_hot(&mut binned, start);
        }
        binned
    }
}
