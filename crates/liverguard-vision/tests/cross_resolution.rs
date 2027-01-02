//! Cross-resolution, cross-OS, and emulator-window matching tests.
//!
//! These tests exercise the default `MatcherEngine` (960-wide adaptive
//! normalization, grayscale correlation, ROI full-frame fallback, robust
//! multi-scale pyramid, and session scale learning) on synthetic scenes that
//! reproduce macOS Retina -> Windows / low-DPI emulator playback.

use liverguard_ir::{Bounds, ScaleSpec, Target};
use liverguard_vision::author::create_template;
use liverguard_vision::{AssetStore, Frame, MatcherEngine, Resolver};
use opencv::core::{Mat, Point, Rect, Scalar, Size, CV_8UC3};
use opencv::imgproc;
use opencv::prelude::*;

/// Draw a rich game-like UI button (border, inner bevel, icon shapes, diagonal accents)
/// at `(x, y, w, h)` so template matching has realistic edges and colour structure.
fn draw_game_button(canvas: &mut Mat, x: i32, y: i32, w: i32, h: i32, accent: Scalar) {
    imgproc::rectangle(
        canvas,
        Rect::new(x, y, w, h),
        Scalar::new(28.0, 34.0, 52.0, 0.0),
        -1,
        imgproc::LINE_8,
        0,
    )
    .unwrap();
    let pad = (w.min(h) / 10).max(2);
    imgproc::rectangle(
        canvas,
        Rect::new(x + pad, y + pad, w - pad * 2, h - pad * 2),
        accent,
        (pad / 2).max(1),
        imgproc::LINE_AA,
        0,
    )
    .unwrap();
    // Inner emblem (circle + cross + corner chevron) to mimic a mobile game icon.
    let cx = x + w / 3;
    let cy = y + h / 2;
    let r = (h / 4).max(3);
    imgproc::circle(
        canvas,
        Point::new(cx, cy),
        r,
        Scalar::new(235.0, 220.0, 120.0, 0.0),
        -1,
        imgproc::LINE_AA,
        0,
    )
    .unwrap();
    imgproc::line(
        canvas,
        Point::new(x + w / 2, y + h / 3),
        Point::new(x + (w * 5) / 6, y + h / 3),
        Scalar::new(245.0, 245.0, 245.0, 0.0),
        (h / 12).max(2),
        imgproc::LINE_AA,
        0,
    )
    .unwrap();
    imgproc::line(
        canvas,
        Point::new(x + w / 2, y + (h * 2) / 3),
        Point::new(x + (w * 4) / 5, y + (h * 2) / 3),
        Scalar::new(190.0, 230.0, 255.0, 0.0),
        (h / 14).max(2),
        imgproc::LINE_AA,
        0,
    )
    .unwrap();
}

/// Draw a subtle textured game background so correlation is realistic.
fn make_scene(w: i32, h: i32) -> Mat {
    let mut img =
        Mat::new_rows_cols_with_default(h, w, CV_8UC3, Scalar::new(22.0, 26.0, 32.0, 0.0)).unwrap();
    let step = (w / 16).max(16);
    for gx in (0..w).step_by(step as usize) {
        imgproc::line(
            &mut img,
            Point::new(gx, 0),
            Point::new(gx, h),
            Scalar::new(30.0, 36.0, 44.0, 0.0),
            1,
            imgproc::LINE_8,
            0,
        )
        .unwrap();
    }
    for gy in (0..h).step_by(step as usize) {
        imgproc::line(
            &mut img,
            Point::new(0, gy),
            Point::new(w, gy),
            Scalar::new(30.0, 36.0, 44.0, 0.0),
            1,
            imgproc::LINE_8,
            0,
        )
        .unwrap();
    }
    img
}

#[test]
fn retina_recording_matches_on_lower_resolution_windows_emulator() {
    // User A records on macOS Retina: 2880x1800 physical (1440x900 logical @ 2x).
    let mut mac_img = make_scene(2880, 1800);
    let btn_rect = (2100, 1380, 160, 72);
    draw_game_button(
        &mut mac_img,
        btn_rect.0,
        btn_rect.1,
        btn_rect.2,
        btn_rect.3,
        Scalar::new(60.0, 180.0, 240.0, 0.0),
    );
    let mac_frame = Frame::new(
        mac_img.try_clone().unwrap(),
        Bounds::new(0.0, 0.0, 1440.0, 900.0, 2.0),
    );
    let created = create_template(&mac_frame, btn_rect).unwrap();

    // User B plays on Windows 1280x800 @ 1x with slight cross-OS colour tint.
    let mut win_img = Mat::default();
    imgproc::resize(
        &mac_img,
        &mut win_img,
        Size::new(1280, 800),
        0.0,
        0.0,
        imgproc::INTER_AREA,
    )
    .unwrap();
    let mut tinted = Mat::default();
    opencv::core::add_weighted(
        &win_img,
        1.0,
        &Mat::new_rows_cols_with_default(800, 1280, CV_8UC3, Scalar::new(10.0, 4.0, 0.0, 0.0))
            .unwrap(),
        1.0,
        0.0,
        &mut tinted,
        -1,
    )
    .unwrap();
    let win_frame = Frame::new(tinted, Bounds::new(100.0, 50.0, 1280.0, 800.0, 1.0));

    let mut store = AssetStore::in_memory();
    store
        .put_bytes(&created.target.asset, &created.png)
        .unwrap();
    let mut engine = MatcherEngine::without_reuse(store);

    let hit = engine
        .resolve(
            &Target::Template(created.target),
            "start_btn",
            &win_frame,
            (0.0, 0.0),
        )
        .unwrap()
        .expect("should match across Retina -> 1280x800 with colour shift");

    assert!(
        hit.score >= 0.85,
        "expected high score, got {:.3}",
        hit.score
    );
    let expected_x = 100.0 + ((btn_rect.0 as f64 + btn_rect.2 as f64 / 2.0) / 2880.0) * 1280.0;
    let expected_y = 50.0 + ((btn_rect.1 as f64 + btn_rect.3 as f64 / 2.0) / 1800.0) * 800.0;
    assert!(
        (hit.point.0 - expected_x).abs() < 4.0 && (hit.point.1 - expected_y).abs() < 4.0,
        "click point ({:.1}, {:.1}) drifted from ({:.1}, {:.1})",
        hit.point.0,
        hit.point.1,
        expected_x,
        expected_y
    );
}

#[test]
fn roi_fallback_recovers_target_shifted_by_emulator_sidebar_and_aspect_ratio() {
    // User A records in a clean 1920x1080 window (16:9), button near bottom-right.
    let mut a_img = make_scene(1920, 1080);
    let btn_rect = (1560, 860, 180, 80);
    draw_game_button(
        &mut a_img,
        btn_rect.0,
        btn_rect.1,
        btn_rect.2,
        btn_rect.3,
        Scalar::new(80.0, 210.0, 120.0, 0.0),
    );
    let a_frame = Frame::new(a_img, Bounds::new(0.0, 0.0, 960.0, 540.0, 2.0));
    let created = create_template(&a_frame, btn_rect).unwrap();

    // User B runs on 1280x720 with a wide sidebar + different layout so the button
    // lands far outside the original +/-15% ROI (moved to the left-middle area).
    let mut b_img = make_scene(1280, 720);
    let b_btn = (260, 260, 120, 54);
    draw_game_button(
        &mut b_img,
        b_btn.0,
        b_btn.1,
        b_btn.2,
        b_btn.3,
        Scalar::new(80.0, 210.0, 120.0, 0.0),
    );
    let b_frame = Frame::new(b_img, Bounds::new(0.0, 0.0, 1280.0, 720.0, 1.0));

    let mut store = AssetStore::in_memory();
    store
        .put_bytes(&created.target.asset, &created.png)
        .unwrap();
    let mut engine = MatcherEngine::without_reuse(store);

    let hit = engine
        .resolve(
            &Target::Template(created.target),
            "shifted",
            &b_frame,
            (0.0, 0.0),
        )
        .unwrap()
        .expect("full-frame fallback should recover target outside ROI");

    assert!(
        hit.score >= 0.85,
        "expected score >= 0.85, got {:.3}",
        hit.score
    );
    assert!(
        hit.warnings.iter().any(|w| w == "roi_fallback_fullframe"),
        "expected roi_fallback_fullframe warning, got {:?}",
        hit.warnings
    );
    let expected_x = b_btn.0 as f64 + b_btn.2 as f64 / 2.0;
    let expected_y = b_btn.1 as f64 + b_btn.3 as f64 / 2.0;
    assert!((hit.point.0 - expected_x).abs() < 4.0);
    assert!((hit.point.1 - expected_y).abs() < 4.0);
}

#[test]
fn multiscale_and_session_scale_learning_handle_scaled_emulator_ui() {
    // User A records two buttons at 1920x1080 @ 2x.
    let mut a_img = make_scene(1920, 1080);
    let btn1 = (400, 300, 180, 80);
    let btn2 = (1200, 620, 180, 80);
    draw_game_button(
        &mut a_img,
        btn1.0,
        btn1.1,
        btn1.2,
        btn1.3,
        Scalar::new(220.0, 130.0, 50.0, 0.0),
    );
    draw_game_button(
        &mut a_img,
        btn2.0,
        btn2.1,
        btn2.2,
        btn2.3,
        Scalar::new(70.0, 140.0, 240.0, 0.0),
    );
    let a_frame = Frame::new(a_img, Bounds::new(0.0, 0.0, 960.0, 540.0, 2.0));
    let t1 = create_template(&a_frame, btn1).unwrap();
    let t2 = create_template(&a_frame, btn2).unwrap();

    // User B has a 1280x720 window where UI elements are rendered at ~0.78x of the
    // width-normalized size (e.g. emulator letterboxing / height-scaled HUD).
    let mut b_img = make_scene(1280, 720);
    let scale_bias = 0.78_f64;
    let b_w = (120.0 * scale_bias).round() as i32; // 180 * (1280/1920) = 120 -> * 0.78 = 94
    let b_h = (53.33 * scale_bias).round() as i32; // 80 * (1280/1920) = 53.3 -> * 0.78 = 42
    draw_game_button(
        &mut b_img,
        280,
        210,
        b_w,
        b_h,
        Scalar::new(220.0, 130.0, 50.0, 0.0),
    );
    draw_game_button(
        &mut b_img,
        810,
        420,
        b_w,
        b_h,
        Scalar::new(70.0, 140.0, 240.0, 0.0),
    );
    let b_frame = Frame::new(b_img, Bounds::new(0.0, 0.0, 1280.0, 720.0, 1.0));

    let mut store = AssetStore::in_memory();
    store.put_bytes(&t1.target.asset, &t1.png).unwrap();
    store.put_bytes(&t2.target.asset, &t2.png).unwrap();
    let mut engine = MatcherEngine::without_reuse(store);

    // First target discovers the ~0.78x scale via mstpl and stores it in the session.
    let hit1 = engine
        .resolve(&Target::Template(t1.target), "btn1", &b_frame, (0.0, 0.0))
        .unwrap()
        .expect("btn1 should match via mstpl");
    assert!(hit1.score >= 0.85, "btn1 score {:.3} too low", hit1.score);
    let learned = engine
        .learned_scale()
        .expect("high-confidence match should update learned_scale");
    assert!(
        (learned - scale_bias).abs() < 0.08,
        "expected learned scale near {scale_bias}, got {learned:.3}"
    );

    // Second target leverages learned_scale right inside the `tpl` pass without
    // needing to scan the full multi-scale pyramid.
    let hit2 = engine
        .resolve(&Target::Template(t2.target), "btn2", &b_frame, (0.0, 0.0))
        .unwrap()
        .expect("btn2 should match quickly via learned_scale");
    assert!(hit2.score >= 0.85, "btn2 score {:.3} too low", hit2.score);
    assert_eq!(hit2.strategy, "tpl", "learned scale should resolve in tpl");
}

#[test]
fn miss_populates_last_diagnostic_with_best_raw_score_and_context() {
    let mut a_img = make_scene(1280, 720);
    let btn = (500, 300, 140, 64);
    draw_game_button(
        &mut a_img,
        btn.0,
        btn.1,
        btn.2,
        btn.3,
        Scalar::new(90.0, 160.0, 230.0, 0.0),
    );
    let a_frame = Frame::new(a_img, Bounds::new(0.0, 0.0, 1280.0, 720.0, 1.0));
    let mut created = create_template(&a_frame, btn).unwrap();
    created.target.scale = ScaleSpec::default();

    // Empty scene where the button does not exist at all.
    let empty_frame = Frame::new(
        make_scene(1280, 720),
        Bounds::new(0.0, 0.0, 1280.0, 720.0, 1.0),
    );

    let mut store = AssetStore::in_memory();
    store
        .put_bytes(&created.target.asset, &created.png)
        .unwrap();
    let mut engine = MatcherEngine::without_reuse(store);

    let hit = engine
        .resolve(
            &Target::Template(created.target),
            "missing",
            &empty_frame,
            (0.0, 0.0),
        )
        .unwrap();
    assert!(hit.is_none());

    let diag = engine
        .last_diagnostic()
        .expect("miss should record diagnostic snapshot");
    assert_eq!(diag.reason, "below_floor");
    assert!(diag.used_fullframe);
    assert!(diag.best_score.is_some());
    assert_eq!(diag.canonical_width, 960.0);
}
