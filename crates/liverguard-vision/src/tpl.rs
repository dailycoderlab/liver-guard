//! Template matching primitives: single scale, pyramid multi-scale, NMS.

use liverguard_ir::geometry::py_round;
use liverguard_ir::{Mask, ScaleSpec};
use opencv::core::{self, no_array, Mat, MatTraitConst, MatTraitManual, Point, Scalar, CV_32F};
use opencv::imgproc;
use opencv::prelude::*;

use crate::util::{resize_by, std_dev, to_gray, Result};

/// Templates flatter than this carry no correlation signal.
pub const LOW_TEXTURE_STD: f64 = 2.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Match {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub score: f64,
    pub scale: f64,
}

impl Match {
    pub fn center(&self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }
}

/// Optionally reduce an image to its edge map. Edge matching survives skin
/// changes and colour tints because it only looks at structure; it is not the
/// default because it throws away colour information.
pub fn to_match_space(image: &Mat, mask: Mask) -> Result<Mat> {
    if mask != Mask::Edges {
        return Ok(image.try_clone()?);
    }
    let gray = to_gray(image)?;
    let mut edges = Mat::default();
    imgproc::canny(&gray, &mut edges, 50.0, 150.0, 3, false)?;
    Ok(edges)
}

/// Convert to a single-channel matching space (grayscale by default, or Canny
/// edges when requested). Grayscale matching is ~3x faster and resists cross-OS
/// colour-space drift (macOS Display P3 vs Windows sRGB), while `verify::color_similarity`
/// still guards colour identity on the original BGR pixels.
pub fn to_match_space_gray(image: &Mat, mask: Mask) -> Result<Mat> {
    if mask == Mask::Edges {
        return to_match_space(image, mask);
    }
    to_gray(image)
}

/// Raw correlation map, or `None` when the sizes or texture make it meaningless.
pub fn match_at_scale(image: &Mat, template: &Mat) -> Result<Option<Mat>> {
    let (ih, iw) = (image.rows(), image.cols());
    let (th, tw) = (template.rows(), template.cols());
    if th > ih || tw > iw || th < 4 || tw < 4 {
        return Ok(None);
    }
    if std_dev(template)? < LOW_TEXTURE_STD {
        // TM_CCOEFF_NORMED of a constant patch is 1.0 everywhere, which would
        // look like a perfect match at the top-left corner.
        return Ok(None);
    }
    let mut result = Mat::default();
    imgproc::match_template(
        image,
        template,
        &mut result,
        imgproc::TM_CCOEFF_NORMED,
        &no_array(),
    )?;
    debug_assert_eq!(result.typ(), CV_32F);
    for value in result.data_typed_mut::<f32>()? {
        if !value.is_finite() {
            *value = 0.0;
        }
    }
    Ok(Some(result))
}

fn max_loc(map: &Mat) -> Result<(f64, Point)> {
    let mut max_val = 0.0;
    let mut loc = Point::new(0, 0);
    core::min_max_loc(
        map,
        None,
        Some(&mut max_val),
        None,
        Some(&mut loc),
        &no_array(),
    )?;
    Ok((max_val, loc))
}

/// Non-maximum suppression by blacking out the neighbourhood of each hit: take
/// the global max, record it, paint over that area, repeat.
pub fn collect_peaks(
    result: &Mat,
    template_w: i32,
    template_h: i32,
    threshold: f64,
    limit: usize,
) -> Result<Vec<Match>> {
    if result.empty() {
        return Ok(vec![]);
    }
    let mut work = result.try_clone()?;
    let radius_x = (template_w / 2).max(2);
    let radius_y = (template_h / 2).max(2);
    let mut out = Vec::new();

    while out.len() < limit {
        let (max_val, loc) = max_loc(&work)?;
        if max_val < threshold {
            break;
        }
        out.push(Match {
            x: loc.x as f64,
            y: loc.y as f64,
            w: template_w as f64,
            h: template_h as f64,
            score: max_val,
            scale: 1.0,
        });
        let x0 = (loc.x - radius_x).max(0);
        let y0 = (loc.y - radius_y).max(0);
        let x1 = work.cols().min(loc.x + radius_x + 1);
        let y1 = work.rows().min(loc.y + radius_y + 1);
        let mut region = Mat::roi_mut(&mut work, core::Rect::new(x0, y0, x1 - x0, y1 - y0))?;
        region.set_to(&Scalar::all(-1.0), &no_array())?;
    }
    Ok(out)
}

pub fn scale_ladder(spec: &ScaleSpec) -> Vec<f64> {
    let mut low = spec.min;
    let mut high = spec.max;
    let mut steps = spec.steps as i64;
    low = low.min(3.0).max(0.2);
    high = high.min(3.0).max(low);
    steps = steps.min(21).max(1);
    if steps == 1 {
        return vec![(low + high) / 2.0];
    }
    let step = (high - low) / (steps - 1) as f64;
    (0..steps)
        .map(|i| liverguard_ir::geometry::round_to(low + step * i as f64, 4))
        .collect()
}

/// Build an expanded scale ladder for cross-resolution / emulator playback:
/// covers wider scale drift than the 0.7..=1.5 default and injects any
/// session-learned scale prior right around the expected ratio.
pub fn expanded_scale_ladder(spec: &ScaleSpec, learned_scale: Option<f64>) -> Vec<f64> {
    let mut scales = scale_ladder(spec);
    if spec.mode == liverguard_ir::ScaleMode::Auto {
        for &extra in &[0.5, 0.6, 1.65, 1.8] {
            if !scales.iter().any(|&s| (s - extra).abs() < 0.03) {
                scales.push(extra);
            }
        }
    }
    if let Some(learned) = learned_scale {
        if (0.4..=2.5).contains(&learned) {
            for factor in [0.96, 1.0, 1.04] {
                let candidate =
                    liverguard_ir::geometry::round_to((learned * factor).clamp(0.25, 3.0), 4);
                if !scales.iter().any(|&s| (s - candidate).abs() < 0.015) {
                    scales.push(candidate);
                }
            }
        }
    }
    scales.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    scales
}

/// Output of a match pass together with the highest raw correlation observed
/// (even when below `threshold`), used for diagnostics when a target misses.
#[derive(Debug, Clone)]
pub struct MatchPass {
    pub matches: Vec<Match>,
    pub best_raw_score: Option<f64>,
    pub best_raw_scale: Option<f64>,
}

impl MatchPass {
    pub fn empty() -> Self {
        Self {
            matches: Vec::new(),
            best_raw_score: None,
            best_raw_scale: None,
        }
    }
}

const COARSE_TOP_K: usize = 3;
const MIN_COARSE_TPL_SIDE: f64 = 10.0;

/// Coarse-to-fine search over a scale ladder.
///
/// Coarse: half resolution when the work is large, every scale, pick the best.
/// Fine: full resolution, three scales around the winner, small window.
pub fn multi_scale_match(
    search: &Mat,
    template: &Mat,
    scales: &[f64],
    threshold: f64,
    max_count: usize,
) -> Result<Vec<Match>> {
    if search.empty() || template.empty() {
        return Ok(vec![]);
    }
    if std_dev(template)? < LOW_TEXTURE_STD {
        return Ok(vec![]);
    }

    let (ih, iw) = (search.rows(), search.cols());
    let (th, tw) = (template.rows(), template.cols());
    // Only downscale when the work would be expensive.
    let work_area = iw as f64 * ih as f64 * tw as f64 * th as f64;
    let coarse = if work_area > 4_000_000.0 { 0.5 } else { 1.0 };
    let search_coarse = if coarse != 1.0 {
        resize_by(search, coarse)?
    } else {
        search.try_clone()?
    };

    let mut best: Option<(f64, f64, i32, i32)> = None;
    for &scale in scales {
        let factor = scale * coarse;
        let tpl = resize_by(template, factor)?;
        if tpl.rows() > search_coarse.rows() || tpl.cols() > search_coarse.cols() {
            continue;
        }
        let Some(result) = match_at_scale(&search_coarse, &tpl)? else {
            continue;
        };
        let (max_val, loc) = max_loc(&result)?;
        if best.map_or(true, |b| max_val > b.0) {
            best = Some((max_val, scale, loc.x, loc.y));
        }
    }

    let Some((_, best_scale, coarse_x, coarse_y)) = best else {
        return Ok(vec![]);
    };

    let mut fine_scales = vec![
        (best_scale * 0.97).max(0.2),
        best_scale,
        (best_scale * 1.03).min(3.0),
    ];
    fine_scales.sort_by(|a, b| a.partial_cmp(b).unwrap());
    fine_scales.dedup();

    // The coarse image was scaled BY `coarse`, so a coarse coordinate maps back
    // by dividing by it.
    let full_x = coarse_x as f64 / coarse;
    let full_y = coarse_y as f64 / coarse;
    let pad = 12;
    let tpl_w = py_round(tw as f64 * best_scale) as i32;
    let tpl_h = py_round(th as f64 * best_scale) as i32;
    let wx0 = ((full_x as i32) - pad).max(0);
    let wy0 = ((full_y as i32) - pad).max(0);
    let wx1 = iw.min(full_x as i32 + tpl_w + pad + 1);
    let wy1 = ih.min(full_y as i32 + tpl_h + pad + 1);
    if wx1 <= wx0 || wy1 <= wy0 {
        return Ok(vec![]);
    }
    let window = crate::util::crop(search, wx0, wy0, wx1 - wx0, wy1 - wy0)?;

    let mut matches = Vec::new();
    for scale in fine_scales {
        let tpl = resize_by(template, scale)?;
        if tpl.rows() > window.rows() || tpl.cols() > window.cols() {
            continue;
        }
        let Some(result) = match_at_scale(&window, &tpl)? else {
            continue;
        };
        for peak in collect_peaks(&result, tpl.cols(), tpl.rows(), threshold, max_count)? {
            matches.push(Match {
                x: peak.x + wx0 as f64,
                y: peak.y + wy0 as f64,
                w: tpl.cols() as f64,
                h: tpl.rows() as f64,
                score: peak.score,
                scale,
            });
        }
    }

    matches.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap());
    matches.truncate(max_count);
    Ok(matches)
}

/// Robust coarse-to-fine multi-scale search for cross-resolution matching.
///
/// Differences from `multi_scale_match`:
/// 1. Never downscales in the coarse pass if doing so would crush small templates
///    below `MIN_COARSE_TPL_SIDE` pixels.
/// 2. Refines the top-K coarse peaks instead of only top-1, preventing a single
///    coarse false positive from locking the fine window onto the wrong spot.
/// 3. Reports the highest raw correlation observed even when below `threshold`.
pub fn multi_scale_match_robust(
    search: &Mat,
    template: &Mat,
    scales: &[f64],
    threshold: f64,
    max_count: usize,
) -> Result<MatchPass> {
    if search.empty() || template.empty() {
        return Ok(MatchPass::empty());
    }
    if std_dev(template)? < LOW_TEXTURE_STD {
        return Ok(MatchPass::empty());
    }

    let (ih, iw) = (search.rows(), search.cols());
    let (th, tw) = (template.rows(), template.cols());
    let min_scale = scales.iter().copied().fold(f64::INFINITY, f64::min);
    let min_side = (th.min(tw) as f64) * min_scale.min(1.0);

    let work_area = iw as f64 * ih as f64 * tw as f64 * th as f64;
    let coarse = if work_area > 8_000_000.0 && min_side * 0.5 >= MIN_COARSE_TPL_SIDE {
        0.5
    } else {
        1.0
    };
    let search_coarse = if coarse != 1.0 {
        resize_by(search, coarse)?
    } else {
        search.try_clone()?
    };

    let mut coarse_peaks: Vec<(f64, f64, i32, i32)> = Vec::new();
    for &scale in scales {
        let factor = scale * coarse;
        let tpl = resize_by(template, factor)?;
        if tpl.rows() > search_coarse.rows() || tpl.cols() > search_coarse.cols() {
            continue;
        }
        let Some(result) = match_at_scale(&search_coarse, &tpl)? else {
            continue;
        };
        let (max_val, loc) = max_loc(&result)?;
        coarse_peaks.push((max_val, scale, loc.x, loc.y));
    }

    if coarse_peaks.is_empty() {
        return Ok(MatchPass::empty());
    }

    coarse_peaks.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut best_raw_score = Some(coarse_peaks[0].0);
    let mut best_raw_scale = Some(coarse_peaks[0].1);
    coarse_peaks.truncate(COARSE_TOP_K);

    let mut matches = Vec::new();
    for &(_, best_scale, coarse_x, coarse_y) in &coarse_peaks {
        let mut fine_scales = vec![
            (best_scale * 0.96).max(0.2),
            best_scale,
            (best_scale * 1.04).min(3.0),
        ];
        fine_scales.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        fine_scales.dedup_by(|a, b| (*a - *b).abs() < 1e-4);

        let full_x = coarse_x as f64 / coarse;
        let full_y = coarse_y as f64 / coarse;
        let pad = 16;
        let tpl_w = py_round(tw as f64 * best_scale) as i32;
        let tpl_h = py_round(th as f64 * best_scale) as i32;
        let wx0 = ((full_x as i32) - pad).max(0);
        let wy0 = ((full_y as i32) - pad).max(0);
        let wx1 = iw.min(full_x as i32 + tpl_w + pad + 1);
        let wy1 = ih.min(full_y as i32 + tpl_h + pad + 1);
        if wx1 <= wx0 || wy1 <= wy0 {
            continue;
        }
        let window = crate::util::crop(search, wx0, wy0, wx1 - wx0, wy1 - wy0)?;

        for scale in fine_scales {
            let tpl = resize_by(template, scale)?;
            if tpl.rows() > window.rows() || tpl.cols() > window.cols() {
                continue;
            }
            let Some(result) = match_at_scale(&window, &tpl)? else {
                continue;
            };
            let (peak_val, _) = max_loc(&result)?;
            if best_raw_score.map_or(true, |prev| peak_val > prev) {
                best_raw_score = Some(peak_val);
                best_raw_scale = Some(scale);
            }
            for peak in collect_peaks(&result, tpl.cols(), tpl.rows(), threshold, max_count)? {
                matches.push(Match {
                    x: peak.x + wx0 as f64,
                    y: peak.y + wy0 as f64,
                    w: tpl.cols() as f64,
                    h: tpl.rows() as f64,
                    score: peak.score,
                    scale,
                });
            }
        }
    }

    matches.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    dedup_overlapping(&mut matches, max_count);
    Ok(MatchPass {
        matches,
        best_raw_score,
        best_raw_scale,
    })
}

fn dedup_overlapping(matches: &mut Vec<Match>, limit: usize) {
    let mut kept: Vec<Match> = Vec::with_capacity(limit.min(matches.len()));
    for m in matches.drain(..) {
        let duplicate = kept.iter().any(|k| {
            let dx = (m.center().0 - k.center().0).abs();
            let dy = (m.center().1 - k.center().1).abs();
            dx < k.w.min(m.w) * 0.4 && dy < k.h.min(m.h) * 0.4
        });
        if !duplicate {
            kept.push(m);
            if kept.len() >= limit {
                break;
            }
        }
    }
    *matches = kept;
}

pub fn single_scale_match(
    search: &Mat,
    template: &Mat,
    threshold: f64,
    max_count: usize,
) -> Result<Vec<Match>> {
    let Some(result) = match_at_scale(search, template)? else {
        return Ok(vec![]);
    };
    collect_peaks(
        &result,
        template.cols(),
        template.rows(),
        threshold,
        max_count,
    )
}

/// Single-scale match at `scale`, returning both peaks above `threshold` and the
/// best raw correlation seen (for miss diagnostics).
pub fn single_scale_match_at(
    search: &Mat,
    template: &Mat,
    scale: f64,
    threshold: f64,
    max_count: usize,
) -> Result<MatchPass> {
    let scaled = if (scale - 1.0).abs() > 1e-4 {
        resize_by(template, scale)?
    } else {
        template.try_clone()?
    };
    let Some(result) = match_at_scale(search, &scaled)? else {
        return Ok(MatchPass::empty());
    };
    let (max_val, _) = max_loc(&result)?;
    let mut matches = collect_peaks(&result, scaled.cols(), scaled.rows(), threshold, max_count)?;
    for m in &mut matches {
        m.scale = scale;
    }
    Ok(MatchPass {
        matches,
        best_raw_score: Some(max_val),
        best_raw_scale: Some(scale),
    })
}
