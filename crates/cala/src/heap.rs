//! The browser build's heap: dlmalloc (Rust's own wasm32 allocator) on a
//! system layer that grows the linear memory geometrically.
//!
//! dlmalloc asks the system for just what one allocation lacks, rounded up to
//! 64 KiB pages, so a burst of new allocations grows the memory once per page
//! or so. WebKit can copy the whole linear memory on a `memory.grow`, so each
//! grow costs time in proportion to the heap, and a burst of small grows on a
//! large heap (the Final settle's first factor window) stalls Safari where
//! Chrome, which grows in place, does not. Growing by at least
//! `1 / GROW_SHARE` of the heap ([`grow_bytes`]) makes the number of grows
//! logarithmic in the heap's size. See
//! tools/cala-eval/results/2026-12-01-safari-heap-growth.md.
//!
//! The pages reserved ahead are untouched until used, so a browser that
//! grows lazily maps them only then; the linear memory (`calaWasmHeapBytes`)
//! reads up to `1 / GROW_SHARE` larger than the bytes in use.

/// A grow takes at least this share of the heap (as a divisor: an eighth).
pub const GROW_SHARE: usize = 8;

/// A grow takes at least this many bytes.
pub const GROW_MIN_BYTES: usize = 4 << 20;

/// WASM page size, bytes.
pub const PAGE_BYTES: usize = 64 << 10;

/// Bytes to grow a heap of `heap` bytes by when the allocator lacks `request`
/// bytes: the most of `request`, `heap / GROW_SHARE` and [`GROW_MIN_BYTES`],
/// rounded up to whole pages. Never less than `request`.
pub fn grow_bytes(request: usize, heap: usize) -> usize {
    let want = request.max(heap / GROW_SHARE).max(GROW_MIN_BYTES);
    want.div_ceil(PAGE_BYTES).saturating_mul(PAGE_BYTES)
}

#[cfg(all(target_arch = "wasm32", not(target_feature = "atomics")))]
mod wasm {
    use super::{grow_bytes, PAGE_BYTES};
    use core::alloc::{GlobalAlloc, Layout};
    use core::arch::wasm32::{memory_grow, memory_size};
    use core::cell::UnsafeCell;
    use core::ptr;
    use dlmalloc::{Allocator, Dlmalloc};

    /// dlmalloc's system layer: fresh pages from `memory.grow`, by
    /// [`grow_bytes`]; when that much cannot be had, just what was asked.
    struct Geometric;

    /// Grow the memory by `bytes` (whole pages): the new region, or `None`.
    fn grow(bytes: usize) -> Option<(*mut u8, usize)> {
        let pages = bytes / PAGE_BYTES;
        let prev = memory_grow(0, pages);
        if prev == usize::MAX {
            return None;
        }
        let base = prev * PAGE_BYTES;
        // A region that ends at the top of the address space: its last bytes
        // stay unused, as a pointer may not wrap to 0 (dlmalloc's own rule).
        let size = if base.wrapping_add(bytes) == 0 {
            bytes - 16
        } else {
            bytes
        };
        Some((base as *mut u8, size))
    }

    // SAFETY: the regions handed out are fresh pages of the linear memory,
    // owned by dlmalloc from then on; nothing is ever given back.
    unsafe impl Allocator for Geometric {
        fn alloc(&self, size: usize) -> (*mut u8, usize, u32) {
            let heap = memory_size(0) * PAGE_BYTES;
            let exact = size.div_ceil(PAGE_BYTES) * PAGE_BYTES;
            match grow(grow_bytes(size, heap)).or_else(|| grow(exact)) {
                Some((base, size)) => (base, size, 0),
                None => (ptr::null_mut(), 0, 0),
            }
        }

        fn remap(&self, _ptr: *mut u8, _old: usize, _new: usize, _can_move: bool) -> *mut u8 {
            ptr::null_mut()
        }

        fn free_part(&self, _ptr: *mut u8, _old: usize, _new: usize) -> bool {
            false
        }

        fn free(&self, _ptr: *mut u8, _size: usize) -> bool {
            false
        }

        fn can_release_part(&self, _flags: u32) -> bool {
            false
        }

        fn allocates_zeros(&self) -> bool {
            true
        }

        fn page_size(&self) -> usize {
            PAGE_BYTES
        }
    }

    struct Heap(UnsafeCell<Dlmalloc<Geometric>>);

    // SAFETY: wasm32 without the `atomics` feature runs one thread per
    // instance (the cfg above), so the allocator is never entered twice.
    unsafe impl Sync for Heap {}

    #[global_allocator]
    static HEAP: Heap = Heap(UnsafeCell::new(Dlmalloc::new_with_allocator(Geometric)));

    // SAFETY: each method forwards to dlmalloc with the caller's layout,
    // under the contracts of `GlobalAlloc` that dlmalloc's methods share.
    unsafe impl GlobalAlloc for Heap {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            (*self.0.get()).malloc(layout.size(), layout.align())
        }

        unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
            (*self.0.get()).calloc(layout.size(), layout.align())
        }

        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            (*self.0.get()).free(ptr, layout.size(), layout.align())
        }

        unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
            (*self.0.get()).realloc(ptr, layout.size(), layout.align(), new_size)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_requests_on_a_small_heap_take_the_minimum() {
        assert_eq!(grow_bytes(1, 0), GROW_MIN_BYTES);
        assert_eq!(grow_bytes(PAGE_BYTES, 2 << 20), GROW_MIN_BYTES);
    }

    #[test]
    fn a_large_heap_grows_by_its_share() {
        let heap = 400 << 20;
        assert_eq!(grow_bytes(PAGE_BYTES, heap), heap / GROW_SHARE);
    }

    #[test]
    fn a_large_request_is_granted_whole_in_pages() {
        let request = (100 << 20) + 1;
        let g = grow_bytes(request, 8 << 20);
        assert!(g >= request);
        assert_eq!(g % PAGE_BYTES, 0);
        assert!(g - request < PAGE_BYTES);
    }

    #[test]
    fn growth_is_geometric() {
        // 1 GiB reached from 300 MiB in page-sized requests: a handful of
        // grows instead of one per page.
        let (mut heap, mut grows) = (300usize << 20, 0);
        while heap < 1 << 30 {
            heap += grow_bytes(PAGE_BYTES, heap);
            grows += 1;
        }
        assert!(grows <= 11, "{grows} grows");
    }
}
