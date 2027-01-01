//! Target resolution: from a stored crop to a clickable point on this device.

use std::time::Instant;

use liverguard_ir::geometry::{point_in_box, py_round, roi_to_pixels, Rect};
use liverguard_ir::{Multi, PointTarget, Strategy, Target, TemplateTarget, Verify};
use opencv::core::Mat;
use opencv::prelude::*;

use crate::assets::AssetStore;
use crate::frame::Frame;
use crate::keypoint;
use crate::normalize::{
    effective_canonical_width, template_factor, Normalized, CANONICAL_WIDTH,
    DEFAULT_CANONICAL_WIDTH,
};
use crate::tpl::{
    expanded_scale_ladder, multi_scale_match, multi_scale_match_robust, scale_ladder,
    single_scale_match, single_scale_match_at, to_match_space, to_match_space_gray, Match,
    LOW_TEXTURE_STD,
};
use crate::track::Tracker;
use crate::util::{crop, resize_by, std_dev, Result};
use crate::verify::{color_similarity, MIN_SIMILARITY};

#[derive(Debug, Clone)]
pub struct Hit {
    /// Matched control in global logical points.
    pub rect: Rect,
    /// Click point in global logical points, after anchor and jitter.
    pub point: (f64, f64),
    pub score: f64,
    pub strategy: String,
    pub elapsed_ms: f64,
    pub reused: bool,
    pub warnings: Vec<String>,
}

/// Diagnostic snapshot of the most recent template resolution attempt, useful
/// for explaining `target not matched` and low-score rejections in run logs.
#[derive(Debug, Clone)]
pub struct MatchDiagnostic {
    pub best_score: Option<f64>,
    pub best_scale: Option<f64>,
    pub used_fullframe: bool,
    pub canonical_width: f64,
    pub frame_size: (i32, i32),
    pub template_size: (i32, i32),
    pub strategy: String,
    pub reason: &'static str,
}

/// Anything that can turn a target into a clickable hit. The interpreter only
/// sees this trait, which keeps run logic testable without real matching.
pub trait Resolver {
    fn resolve(
        &mut self,
        target: &Target,
        target_id: &str,
        frame: &Frame,
        offset: (f64, f64),
    ) -> Result<Option<Hit>>;

    fn last_diagnostic(&self) -> Option<&MatchDiagnostic> {
        None
    }
}

impl Resolver for MatcherEngine {
    fn resolve(
        &mut self,
        target: &Target,
        target_id: &str,
        frame: &Frame,
        offset: (f64, f64),
    ) -> Result<Option<Hit>> {
        MatcherEngine::resolve(self, target, target_id, frame, offset)
    }

    fn last_diagnostic(&self) -> Option<&MatchDiagnostic> {
        self.last_diagnostic.as_ref()
    }
}

pub struct MatcherEngine {
    pub assets: AssetStore,
    pub tracker: Tracker,
    pub canonical_width: f64,
    pub allow_reuse: bool,
    legacy_mode: bool,
    learned_scale: Option<f64>,
    last_diagnostic: Option<MatchDiagnostic>,
}

impl MatcherEngine {
    pub fn new(assets: AssetStore) -> Self {
        Self {
            assets,
            tracker: Tracker::default(),
            canonical_width: DEFAULT_CANONICAL_WIDTH,
            allow_reuse: true,
            legacy_mode: false,
            learned_scale: None,
            last_diagnostic: None,
        }
    }

    pub fn without_reuse(assets: AssetStore) -> Self {
        Self {
            allow_reuse: false,
            ..Self::new(assets)
        }
    }

    /// Frozen 480-wide reference behaviour kept solely for golden fixture parity.
    pub fn legacy_reference(assets: AssetStore) -> Self {
        Self {
            assets,
            tracker: Tracker::default(),
            canonical_width: CANONICAL_WIDTH,
            allow_reuse: false,
            legacy_mode: true,
            learned_scale: None,
            last_diagnostic: None,
        }
    }

    /// Session-learned scale bias observed from high-confidence matches on this surface.
    pub fn learned_scale(&self) -> Option<f64> {
        self.learned_scale
    }

    /// `offset` is a jitter as a fraction of the matched box, applied to the
    /// click point (also on the reuse path, otherwise only the first of several
    /// taps on one target would be offset).
    pub fn resolve(
        &mut self,
        target: &Target,
        target_id: &str,
        frame: &Frame,
        offset: (f64, f64),
    ) -> Result<Option<Hit>> {
        let started = Instant::now();
        self.last_diagnostic = None;
        match target {
            Target::Point(point) => Ok(resolve_point(point, frame, offset, started)),
            Target::Template(template) => {
                if self.legacy_mode {
                    self.resolve_template_legacy(template, target_id, frame, offset, started)
                } else {
                    self.resolve_template(template, target_id, frame, offset, started)
                }
            }
        }
    }

    fn resolve_template_legacy(
        &mut self,
        target: &TemplateTarget,
        target_id: &str,
        frame: &Frame,
        offset: (f64, f64),
        started: Instant,
    ) -> Result<Option<Hit>> {
        let mut warnings: Vec<String> = Vec::new();
        let frame_hash = frame.hash()?.to_string();

        if self.allow_reuse {
            if let Some(remembered) = self.tracker.reusable(target_id, &frame_hash) {
                let mut point = remembered.point;
                if offset != (0.0, 0.0) {
                    point = (
                        point.0 + offset.0 * remembered.rect.w,
                        point.1 + offset.1 * remembered.rect.h,
                    );
                }
                return Ok(Some(Hit {
                    rect: remembered.rect,
                    point,
                    score: remembered.score,
                    strategy: "reuse".to_string(),
                    elapsed_ms: elapsed_ms(started),
                    reused: true,
                    warnings,
                }));
            }
        }

        let normalized = frame.normalized(self.canonical_width)?;
        let factor = template_factor(
            target.record_width,
            target.record_scale,
            frame.bounds.w,
            self.canonical_width,
        );
        let template_raw = match self.assets.get_scaled(&target.asset, factor) {
            Ok(template) => template,
            Err(_) => return Ok(None),
        };

        if std_dev(&template_raw)? < LOW_TEXTURE_STD {
            warnings.push("low_texture_template".to_string());
        }

        let (search_raw, origin) = search_region(&normalized, target)?;
        if search_raw.empty() {
            return Ok(None);
        }

        let search_space = to_match_space(&search_raw, target.mask)?;
        let template_space = to_match_space(&template_raw, target.mask)?;

        let (matches, tried) = run_strategies_legacy(target, &search_space, &template_space)?;
        if matches.is_empty() {
            return Ok(None);
        }

        let scored = self.verify(target, matches, &search_raw, &template_raw, &mut warnings)?;
        let Some(chosen) = self.select(target, scored, &search_raw, target_id) else {
            return Ok(None);
        };

        let rect = normalized.rect_to_logical(
            origin.0 as f64 + chosen.x,
            origin.1 as f64 + chosen.y,
            chosen.w,
            chosen.h,
        );
        let mut point = point_in_box((target.anchor[0], target.anchor[1]), &rect);
        point = (point.0 + offset.0 * rect.w, point.1 + offset.1 * rect.h);

        if chosen.score < target.threshold {
            warnings.push("below_threshold".to_string());
        }

        let hit = Hit {
            rect,
            point,
            score: chosen.score,
            strategy: tried,
            elapsed_ms: elapsed_ms(started),
            reused: false,
            warnings,
        };
        self.tracker
            .remember(target_id, &frame_hash, hit.rect, hit.score, hit.point);
        Ok(Some(hit))
    }

    fn resolve_template(
        &mut self,
        target: &TemplateTarget,
        target_id: &str,
        frame: &Frame,
        offset: (f64, f64),
        started: Instant,
    ) -> Result<Option<Hit>> {
        let mut warnings: Vec<String> = Vec::new();
        let frame_hash = frame.hash()?.to_string();

        if self.allow_reuse {
            if let Some(remembered) = self.tracker.reusable(target_id, &frame_hash) {
                let mut point = remembered.point;
                if offset != (0.0, 0.0) {
                    point = (
                        point.0 + offset.0 * remembered.rect.w,
                        point.1 + offset.1 * remembered.rect.h,
                    );
                }
                return Ok(Some(Hit {
                    rect: remembered.rect,
                    point,
                    score: remembered.score,
                    strategy: "reuse".to_string(),
                    elapsed_ms: elapsed_ms(started),
                    reused: true,
                    warnings,
                }));
            }
        }

        let eff_width = effective_canonical_width(frame.width(), self.canonical_width);
        let normalized = frame.normalized(eff_width)?;
        let factor = template_factor(
            target.record_width,
            target.record_scale,
            frame.bounds.w,
            eff_width,
        );
        let template_raw = match self.assets.get_scaled(&target.asset, factor) {
            Ok(template) => template,
            Err(_) => {
                self.last_diagnostic = Some(MatchDiagnostic {
                    best_score: None,
                    best_scale: None,
                    used_fullframe: false,
                    canonical_width: eff_width,
                    frame_size: (frame.width(), frame.height()),
                    template_size: (0, 0),
                    strategy: String::new(),
                    reason: "missing_asset",
                });
                return Ok(None);
            }
        };

        let tpl_size = (template_raw.cols(), template_raw.rows());
        if std_dev(&template_raw)? < LOW_TEXTURE_STD {
            warnings.push("low_texture_template".to_string());
        }

        let template_space = to_match_space_gray(&template_raw, target.mask)?;

        let mut roi_warnings = Vec::new();
        let roi_attempt = self.attempt_region(
            &normalized,
            &target.roi,
            target,
            target_id,
            &template_raw,
            &template_space,
            &mut roi_warnings,
        )?;

        let need_fullframe = !is_full_frame(&target.roi)
            && roi_attempt
                .chosen
                .map_or(true, |m| m.score < target.threshold);

        let (attempt, attempt_warnings, used_fullframe) = if need_fullframe {
            let mut full_warnings = Vec::new();
            let full_attempt = self.attempt_region(
                &normalized,
                &[0.0, 0.0, 1.0, 1.0],
                target,
                target_id,
                &template_raw,
                &template_space,
                &mut full_warnings,
            )?;
            let full_wins = match (roi_attempt.chosen, full_attempt.chosen) {
                (None, Some(_)) => true,
                (Some(r), Some(f)) => f.score > r.score + 1e-4,
                _ => false,
            };
            if full_wins {
                full_warnings.push("roi_fallback_fullframe".to_string());
                (full_attempt, full_warnings, true)
            } else {
                // Keep the highest raw diagnostic score across both attempts.
                let mut merged = roi_attempt;
                if full_attempt.best_raw_score.unwrap_or(-1.0)
                    > merged.best_raw_score.unwrap_or(-1.0)
                {
                    merged.best_raw_score = full_attempt.best_raw_score;
                    merged.best_raw_scale = full_attempt.best_raw_scale;
                }
                (merged, roi_warnings, true)
            }
        } else {
            (roi_attempt, roi_warnings, false)
        };

        warnings.extend(attempt_warnings);
        let strategy = if used_fullframe && attempt.chosen.is_some() && !attempt.tried.is_empty() {
            format!("{}+full", attempt.tried)
        } else {
            attempt.tried
        };

        let Some(chosen) = attempt.chosen else {
            let reason = if warnings.iter().any(|w| w == "low_texture_template") {
                "low_texture_template"
            } else if attempt.best_raw_score.is_some() {
                "below_floor"
            } else {
                "no_valid_window"
            };
            self.last_diagnostic = Some(MatchDiagnostic {
                best_score: attempt.best_raw_score,
                best_scale: attempt.best_raw_scale,
                used_fullframe,
                canonical_width: eff_width,
                frame_size: (frame.width(), frame.height()),
                template_size: tpl_size,
                strategy,
                reason,
            });
            return Ok(None);
        };

        if chosen.score >= target.threshold.max(0.8) && (0.4..=2.5).contains(&chosen.scale) {
            self.learned_scale = Some(match self.learned_scale {
                Some(prev) => prev * 0.7 + chosen.scale * 0.3,
                None => chosen.scale,
            });
        }

        self.last_diagnostic = Some(MatchDiagnostic {
            best_score: Some(chosen.score),
            best_scale: Some(chosen.scale),
            used_fullframe,
            canonical_width: eff_width,
            frame_size: (frame.width(), frame.height()),
            template_size: tpl_size,
            strategy: strategy.clone(),
            reason: if chosen.score >= target.threshold {
                "matched"
            } else {
                "below_threshold"
            },
        });

        let rect = normalized.rect_to_logical(
            attempt.origin.0 as f64 + chosen.x,
            attempt.origin.1 as f64 + chosen.y,
            chosen.w,
            chosen.h,
        );
        let mut point = point_in_box((target.anchor[0], target.anchor[1]), &rect);
        point = (point.0 + offset.0 * rect.w, point.1 + offset.1 * rect.h);

        if chosen.score < target.threshold {
            warnings.push("below_threshold".to_string());
        }

        let hit = Hit {
            rect,
            point,
            score: chosen.score,
            strategy,
            elapsed_ms: elapsed_ms(started),
            reused: false,
            warnings,
        };
        self.tracker
            .remember(target_id, &frame_hash, hit.rect, hit.score, hit.point);
        Ok(Some(hit))
    }

    #[allow(clippy::too_many_arguments)]
    fn attempt_region(
        &self,
        normalized: &Normalized,
        roi: &[f64; 4],
        target: &TemplateTarget,
        target_id: &str,
        template_raw: &Mat,
        template_space: &Mat,
        warnings: &mut Vec<String>,
    ) -> Result<RegionAttempt> {
        let (x, y, w, h) = roi_to_pixels(roi, normalized.width, normalized.height);
        let search_raw = crop(&normalized.image, x, y, w, h)?;
        if search_raw.empty() {
            return Ok(RegionAttempt::empty((x, y)));
        }
        let search_space = to_match_space_gray(&search_raw, target.mask)?;
        let outcome =
            run_strategies_robust(target, &search_space, template_space, self.learned_scale)?;
        if outcome.matches.is_empty() {
            return Ok(RegionAttempt {
                chosen: None,
                origin: (x, y),
                tried: outcome.tried,
                best_raw_score: outcome.best_raw_score,
                best_raw_scale: outcome.best_raw_scale,
            });
        }
        let scored = self.verify(target, outcome.matches, &search_raw, template_raw, warnings)?;
        let chosen = self.select(target, scored, &search_raw, target_id);
        Ok(RegionAttempt {
            chosen,
            origin: (x, y),
            tried: outcome.tried,
            best_raw_score: outcome.best_raw_score,
            best_raw_scale: outcome.best_raw_scale,
        })
    }

    fn verify(
        &self,
        target: &TemplateTarget,
        matches: Vec<Match>,
        search_raw: &Mat,
        template_raw: &Mat,
        warnings: &mut Vec<String>,
    ) -> Result<Vec<Match>> {
        if target.verify != Verify::Rgb {
            return Ok(matches);
        }

        let mut kept = Vec::new();
        for m in &matches {
            let x0 = (py_round(m.x) as i32).max(0);
            let y0 = (py_round(m.y) as i32).max(0);
            let x1 = search_raw.cols().min(py_round(m.x + m.w) as i32);
            let y1 = search_raw.rows().min(py_round(m.y + m.h) as i32);
            if x1 <= x0 || y1 <= y0 {
                continue;
            }
            let patch = crop(search_raw, x0, y0, x1 - x0, y1 - y0)?;

            let resized_template = if (m.scale - 1.0).abs() > 0.01 {
                resize_by(template_raw, m.scale)?
            } else {
                template_raw.try_clone()?
            };

            let similarity = color_similarity(&patch, &resized_template);
            if similarity >= MIN_SIMILARITY {
                kept.push(*m);
            } else {
                warnings.push(format!("color_mismatch:{similarity:.2}"));
            }
        }

        if !kept.is_empty() {
            return Ok(kept);
        }

        // Nothing survived the colour check. Returning the geometric best with a
        // warning beats returning nothing: the runtime can still report a
        // low-confidence match instead of a hard failure.
        if let Some(first) = matches.first() {
            warnings.push("color_check_failed".to_string());
            return Ok(vec![*first]);
        }
        Ok(vec![])
    }

    fn select(
        &self,
        target: &TemplateTarget,
        matches: Vec<Match>,
        search: &Mat,
        target_id: &str,
    ) -> Option<Match> {
        if matches.is_empty() {
            return None;
        }
        let mut ordered = matches;
        ordered.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        match target.multi {
            Multi::Highest => return ordered.first().copied(),
            Multi::Nth => {
                if let Some(nth) = target.nth.filter(|n| *n > 0) {
                    let index = (nth as usize).min(ordered.len()) - 1;
                    return ordered.get(index).copied();
                }
            }
            Multi::Center => {
                let (cx, cy) = (search.cols() as f64 / 2.0, search.rows() as f64 / 2.0);
                return ordered.into_iter().min_by(|a, b| {
                    dist2(a.center(), (cx, cy))
                        .partial_cmp(&dist2(b.center(), (cx, cy)))
                        .unwrap()
                });
            }
            Multi::NearestLast => {}
        }

        // nearest-last: prefer the control the script clicked last time.
        if let Some(last) = self.tracker.last_rect(target_id) {
            let anchor = last.center();
            return ordered.into_iter().min_by(|a, b| {
                dist2(a.center(), anchor)
                    .partial_cmp(&dist2(b.center(), anchor))
                    .unwrap()
            });
        }
        ordered.first().copied()
    }
}

fn dist2(a: (f64, f64), b: (f64, f64)) -> f64 {
    (a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)
}

fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

fn resolve_point(
    target: &PointTarget,
    frame: &Frame,
    offset: (f64, f64),
    started: Instant,
) -> Option<Hit> {
    let b = &frame.bounds;
    let x = b.x + target.norm[0] * b.w;
    let y = b.y + target.norm[1] * b.h;
    let zone = target.zone;
    let rect = Rect::new(
        b.x + zone[0] * b.w,
        b.y + zone[1] * b.h,
        zone[2] * b.w,
        zone[3] * b.h,
    );
    if !rect.contains(x, y) {
        return None;
    }
    Some(Hit {
        rect,
        point: (x + offset.0 * rect.w, y + offset.1 * rect.h),
        score: 1.0,
        strategy: "point".to_string(),
        elapsed_ms: elapsed_ms(started),
        reused: false,
        warnings: vec!["no_visual_anchor".to_string()],
    })
}

fn search_region(normalized: &Normalized, target: &TemplateTarget) -> Result<(Mat, (i32, i32))> {
    let (x, y, w, h) = roi_to_pixels(&target.roi, normalized.width, normalized.height);
    Ok((crop(&normalized.image, x, y, w, h)?, (x, y)))
}

fn is_full_frame(roi: &[f64; 4]) -> bool {
    roi[0] <= 0.01 && roi[1] <= 0.01 && roi[0] + roi[2] >= 0.99 && roi[1] + roi[3] >= 0.99
}

struct RegionAttempt {
    chosen: Option<Match>,
    origin: (i32, i32),
    tried: String,
    best_raw_score: Option<f64>,
    best_raw_scale: Option<f64>,
}

impl RegionAttempt {
    fn empty(origin: (i32, i32)) -> Self {
        Self {
            chosen: None,
            origin,
            tried: String::new(),
            best_raw_score: None,
            best_raw_scale: None,
        }
    }
}

struct StrategyOutcome {
    matches: Vec<Match>,
    tried: String,
    best_raw_score: Option<f64>,
    best_raw_scale: Option<f64>,
}

fn run_strategies_legacy(
    target: &TemplateTarget,
    search: &Mat,
    template: &Mat,
) -> Result<(Vec<Match>, String)> {
    let mut tried: Vec<&str> = Vec::new();
    let mut matches = Vec::new();
    let floor = target.warn_threshold.max(0.4);

    for strategy in &target.strategy {
        match strategy {
            Strategy::Tpl => {
                tried.push("tpl");
                matches = single_scale_match(search, template, floor, 3)?;
            }
            Strategy::Mstpl => {
                tried.push("mstpl");
                matches =
                    multi_scale_match(search, template, &scale_ladder(&target.scale), floor, 3)?;
            }
            Strategy::Sift => {
                tried.push("sift");
                matches = keypoint::feature_match(search, template, 0.5)?;
            }
        }
        if !matches.is_empty() {
            break;
        }
    }
    Ok((matches, tried.join("+")))
}

fn run_strategies_robust(
    target: &TemplateTarget,
    search: &Mat,
    template: &Mat,
    learned_scale: Option<f64>,
) -> Result<StrategyOutcome> {
    let mut tried: Vec<&str> = Vec::new();
    let mut best_matches: Vec<Match> = Vec::new();
    let mut best_raw_score: Option<f64> = None;
    let mut best_raw_scale: Option<f64> = None;
    let floor = target.warn_threshold.max(0.4);

    let mut record_raw = |score: Option<f64>, scale: Option<f64>| {
        if let Some(s) = score {
            if best_raw_score.map_or(true, |prev| s > prev) {
                best_raw_score = Some(s);
                best_raw_scale = scale;
            }
        }
    };

    for strategy in &target.strategy {
        match strategy {
            Strategy::Tpl => {
                tried.push("tpl");
                let pass = single_scale_match_at(search, template, 1.0, floor, 3)?;
                record_raw(pass.best_raw_score, pass.best_raw_scale);
                merge_candidates(&mut best_matches, pass.matches);

                // If a previous hit already revealed a scale bias on this window,
                // probe that scale immediately before paying for a full pyramid.
                let cleared = best_matches.iter().any(|m| m.score >= target.threshold);
                if !cleared {
                    if let Some(scale) = learned_scale {
                        if (scale - 1.0).abs() > 0.03 {
                            let learned_pass =
                                single_scale_match_at(search, template, scale, floor, 3)?;
                            record_raw(learned_pass.best_raw_score, learned_pass.best_raw_scale);
                            merge_candidates(&mut best_matches, learned_pass.matches);
                        }
                    }
                }
            }
            Strategy::Mstpl => {
                tried.push("mstpl");
                let scales = expanded_scale_ladder(&target.scale, learned_scale);
                let pass = multi_scale_match_robust(search, template, &scales, floor, 3)?;
                record_raw(pass.best_raw_score, pass.best_raw_scale);
                merge_candidates(&mut best_matches, pass.matches);
            }
            Strategy::Sift => {
                tried.push("sift");
                let found = keypoint::feature_match(search, template, 0.5)?;
                if let Some(top) = found.first() {
                    record_raw(Some(top.score), Some(top.scale));
                }
                merge_candidates(&mut best_matches, found);
            }
        }
        if best_matches.iter().any(|m| m.score >= target.threshold) {
            break;
        }
    }

    Ok(StrategyOutcome {
        matches: best_matches,
        tried: tried.join("+"),
        best_raw_score,
        best_raw_scale,
    })
}

fn merge_candidates(best_matches: &mut Vec<Match>, candidates: Vec<Match>) {
    if candidates.is_empty() {
        return;
    }
    let new_top = candidates
        .iter()
        .map(|m| m.score)
        .fold(f64::NEG_INFINITY, f64::max);
    let cur_top = best_matches
        .iter()
        .map(|m| m.score)
        .fold(f64::NEG_INFINITY, f64::max);
    if new_top > cur_top {
        *best_matches = candidates;
    }
}
