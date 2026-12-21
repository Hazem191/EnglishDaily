/* ========================================
   Certificate of excellence
   ----------------------------------------
   Drawn on a canvas instead of built from DOM so that what she sees on the
   results screen is exactly what downloads as a PNG and what prints: one
   renderer, one layout, no second stylesheet to keep in sync.

   A4 landscape at 96dpi is 1123x794. Everything below is laid out in those
   units and drawn at 2x for a crisp image.

   The certificate itself is English, in the register of a formal school
   certificate. The typefaces ship with the site (img/fonts) and are loaded
   before drawing, so the image is the same on every device instead of
   depending on whatever the student's phone happens to have installed.
   ======================================== */
(function () {
    const W = 1123;
    const H = 794;
    const SCALE = 2;

    const COLORS = {
        paper: '#ffffff',
        deep: '#1b4332',      // headline and rules
        mid: '#40916c',       // the lighter green of the palette
        gold: '#c8a24a',      // soft accent, never bright
        goldInk: '#a8823a',   // gold dark enough to read as type
        ink: '#1b2e26',
        soft: '#46564d',
        dim: '#6f7f75'
    };

    // Shipped faces. The stacks after each name are the fallbacks for a device
    // where the file has not loaded yet.
    const SERIF = "'ED Serif', 'P052', 'Palatino Linotype', Georgia, 'Times New Roman', serif";
    const SCRIPT = "'ED Script', 'URW Chancery L', 'Z003', 'Segoe Script', cursive";
    const ARABIC = "'Noto Naskh Arabic', 'Amiri', 'Traditional Arabic', 'Segoe UI', serif";

    const FONT_FILES = [
        { family: 'ED Serif', weight: '400', style: 'normal', src: 'img/fonts/P052-Roman.otf' },
        { family: 'ED Serif', weight: '700', style: 'normal', src: 'img/fonts/P052-Bold.otf' },
        { family: 'ED Serif', weight: '400', style: 'italic', src: 'img/fonts/P052-Italic.otf' },
        { family: 'ED Script', weight: '400', style: 'normal', src: 'img/fonts/Z003-MediumItalic.otf' }
    ];

    const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December'];

    const PRAISE = 'With sincere thanks and appreciation, and wishes for continued '
        + 'health and progress, we present this certificate in recognition of '
        + 'outstanding excellence.';

    let fontsPromise = null;

    function loadFonts() {
        if (fontsPromise) return fontsPromise;
        fontsPromise = Promise.all(FONT_FILES.map((f) => {
            try {
                const face = new FontFace(f.family, `url(${f.src})`, { weight: f.weight, style: f.style });
                return face.load().then((loaded) => {
                    document.fonts.add(loaded);
                    return true;
                }).catch(() => false);
            } catch (e) {
                return Promise.resolve(false);
            }
        }));
        return fontsPromise;
    }

    function formatDate(d) {
        const dt = d || new Date();
        return `${dt.getDate()} ${EN_MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
    }

    function loadImage(src) {
        return new Promise((resolve) => {
            if (!src) return resolve(null);
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = src;
        });
    }

    const hasArabic = (text) => /[\u0600-\u06FF]/.test(String(text || ''));

    /* Shrinks the font until the line fits, so a long name never spills out. */
    function fitText(ctx, text, maxWidth, startSize, weight, family) {
        let size = startSize;
        do {
            ctx.font = `${weight} ${size}px ${family}`;
            if (ctx.measureText(text).width <= maxWidth) return size;
            size -= 2;
        } while (size > 14);
        return size;
    }

    /* Letter-spaced type. Canvas letterSpacing is not everywhere yet, so the
       gaps are placed by hand: tracking is the whole look of the headline. */
    function trackedWidth(ctx, text, tracking) {
        const chars = Array.from(String(text));
        const glyphs = chars.reduce((sum, ch) => sum + ctx.measureText(ch).width, 0);
        return glyphs + tracking * Math.max(chars.length - 1, 0);
    }

    function trackedText(ctx, text, cx, y, { font, color, tracking = 0, align = 'center' }) {
        ctx.save();
        ctx.font = font;
        ctx.fillStyle = color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        const chars = Array.from(String(text));
        const total = trackedWidth(ctx, text, tracking);
        let x = align === 'center' ? cx - total / 2 : (align === 'right' ? cx - total : cx);
        chars.forEach((ch) => {
            ctx.fillText(ch, x, y);
            x += ctx.measureText(ch).width + tracking;
        });
        ctx.restore();
        return total;
    }

    function wrapLines(ctx, text, maxWidth, font) {
        ctx.save();
        ctx.font = font;
        const words = String(text).split(/\s+/).filter(Boolean);
        const lines = [];
        let line = '';
        words.forEach((word) => {
            const next = line ? `${line} ${word}` : word;
            if (ctx.measureText(next).width > maxWidth && line) {
                lines.push(line);
                line = word;
            } else {
                line = next;
            }
        });
        if (line) lines.push(line);
        ctx.restore();
        return lines;
    }

    /* One ribbon of a corner fan: the band between two concentric ellipses. */
    function ribbon(ctx, cx, cy, rx, ry, thickness, color, a0, a1) {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, a0, a1);
        ctx.ellipse(cx, cy, Math.max(rx - thickness, 1), Math.max(ry - thickness, 1), 0, a1, a0, true);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();
    }

    /* Top-right and bottom-left sweeps, in our green with a gold edge, the way
       the reference has its ribbons in navy and gold. */
    function drawCornerFan(ctx, corner, isFinal) {
        const TR = corner === 'tr';
        const cx = TR ? W : 0;
        const cy = TR ? 0 : H;
        const a0 = TR ? Math.PI / 2 : Math.PI * 1.5;
        const a1 = TR ? Math.PI : Math.PI * 2;
        // Small enough to stay clear of the type: these are corner ornaments,
        // not a frame that eats the page. The final paper carries more gold.
        const bands = isFinal ? [
            { r: 200, t: 14, c: COLORS.deep },
            { r: 182, t: 10, c: COLORS.gold },
            { r: 160, t: 4, c: COLORS.mid },
            { r: 146, t: 5, c: COLORS.gold },
            { r: 128, t: 2, c: 'rgba(27,67,50,0.35)' }
        ] : [
            { r: 196, t: 26, c: COLORS.deep },
            { r: 164, t: 6, c: COLORS.gold },
            { r: 142, t: 4, c: COLORS.mid },
            { r: 124, t: 2, c: 'rgba(200,162,74,0.8)' },
            { r: 110, t: 1.4, c: 'rgba(27,67,50,0.35)' }
        ];
        bands.forEach((b) => ribbon(ctx, cx, cy, b.r, b.r, b.t, b.c, a0, a1));
    }

    /* A gold curl for the corners of the ceremonial frame. */
    function drawFlourish(ctx, x, y, sx, sy) {
        ctx.save();
        ctx.strokeStyle = COLORS.gold;
        ctx.fillStyle = COLORS.gold;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(x, y + sy * 36);
        ctx.quadraticCurveTo(x, y, x + sx * 36, y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + sx * 10, y + sy * 27);
        ctx.quadraticCurveTo(x + sx * 10, y + sy * 10, x + sx * 27, y + sy * 10);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x + sx * 43, y + sy * 5, 1.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x + sx * 5, y + sy * 43, 1.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    /* One branch of laurel: a stem with leaves down both sides, so it reads as
       laurel rather than a row of blobs. */
    function drawLaurel(ctx, cx, cy, dir) {
        ctx.save();
        ctx.strokeStyle = COLORS.gold;
        ctx.fillStyle = COLORS.gold;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(cx, cy + 26);
        ctx.quadraticCurveTo(cx + dir * 12, cy - 2, cx + dir * 4, cy - 32);
        ctx.stroke();
        for (let i = 0; i < 7; i++) {
            const t = i / 6;
            const sx = cx + dir * (2 + Math.sin(t * Math.PI) * 8);
            const sy = cy + 22 - t * 50;
            [-1, 1].forEach((side) => {
                ctx.beginPath();
                ctx.ellipse(sx + side * 6.5, sy, 7, 2.7, dir * side * 0.85 - 0.3, 0, Math.PI * 2);
                ctx.fill();
            });
        }
        ctx.restore();
    }

    /* The ceremonial banner above the title. */
    function drawBanner(ctx, cx, cy, text) {
        const w = 210;
        const h = 32;
        const x0 = cx - w / 2;
        ctx.save();
        ctx.fillStyle = COLORS.gold;
        ctx.beginPath();
        ctx.moveTo(x0 - 18, cy - h / 2);
        ctx.lineTo(x0, cy - h / 2);
        ctx.lineTo(x0, cy + h / 2);
        ctx.lineTo(x0 - 18, cy + h / 2);
        ctx.lineTo(x0 - 8, cy);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(x0 + w + 18, cy - h / 2);
        ctx.lineTo(x0 + w, cy - h / 2);
        ctx.lineTo(x0 + w, cy + h / 2);
        ctx.lineTo(x0 + w + 18, cy + h / 2);
        ctx.lineTo(x0 + w + 8, cy);
        ctx.closePath();
        ctx.fill();
        ctx.fillRect(x0, cy - h / 2, w, h);
        ctx.restore();
        trackedText(ctx, text, cx, cy + 5, {
            font: `700 14px ${SERIF}`,
            color: '#ffffff',
            tracking: 5.2
        });
    }

    function drawFrame(ctx, isFinal) {
        ctx.fillStyle = COLORS.paper;
        ctx.fillRect(0, 0, W, H);

        drawCornerFan(ctx, 'tr', isFinal);
        drawCornerFan(ctx, 'bl', isFinal);

        ctx.save();
        if (isFinal) {
            // The ceremonial frame: a heavy gold rule, a fine gold rule inside
            // it, and the green line that every certificate carries.
            ctx.strokeStyle = COLORS.gold;
            ctx.lineWidth = 3.4;
            ctx.strokeRect(22, 22, W - 44, H - 44);
            ctx.lineWidth = 1;
            ctx.strokeRect(31, 31, W - 62, H - 62);
            ctx.strokeStyle = COLORS.deep;
            ctx.lineWidth = 1.6;
            ctx.strokeRect(43, 43, W - 86, H - 86);
            drawFlourish(ctx, 54, 54, 1, 1);
            drawFlourish(ctx, W - 54, 54, -1, 1);
            drawFlourish(ctx, 54, H - 54, 1, -1);
            drawFlourish(ctx, W - 54, H - 54, -1, -1);
        } else {
            // Double rule: a fine gold line outside a green one.
            ctx.strokeStyle = COLORS.gold;
            ctx.lineWidth = 1.4;
            ctx.strokeRect(26, 26, W - 52, H - 52);
            ctx.strokeStyle = COLORS.deep;
            ctx.lineWidth = 1.6;
            ctx.strokeRect(38, 38, W - 76, H - 76);
        }
        ctx.restore();
    }

    function drawLogo(ctx, img) {
        const size = 44;
        const x = 70;
        const y = 64;
        if (img) ctx.drawImage(img, x, y, size, size);
        trackedText(ctx, 'EnglishDaily', x + size + 14, y + size - 12, {
            font: `700 24px ${SERIF}`,
            color: COLORS.deep,
            tracking: 0.4,
            align: 'left'
        });
    }

    /**
     * Build the certificate canvas.
     * data: { studentName, score, total, examKind, gradeLabel, date, teacherName, logo }
     * examKind: 'daily' (the clean design) or 'final' (the ceremonial one).
     */
    async function build(data) {
        await loadFonts();

        const canvas = document.createElement('canvas');
        canvas.width = W * SCALE;
        canvas.height = H * SCALE;
        const ctx = canvas.getContext('2d');
        ctx.scale(SCALE, SCALE);
        ctx.textBaseline = 'alphabetic';
        ctx.direction = 'ltr';

        const logoImg = await loadImage(data.logo || 'img/icon-192.png');
        const cx = W / 2;
        // The final paper is the ceremonial version of the same certificate:
        // same palette, same faces, richer frame, a banner and a laurel.
        const isFinal = data.examKind === 'final';
        const Y = isFinal
            ? { title: 296, sub: 338, awards: 392, name: 452, rule: 488, meta: 516, praise: 560 }
            : { title: 262, sub: 314, awards: 386, name: 462, rule: 500, meta: 528, praise: 578 };

        drawFrame(ctx, isFinal);
        drawLogo(ctx, logoImg);

        if (isFinal) drawBanner(ctx, cx, 168, 'FINAL EXAM');

        // ---- headline
        trackedText(ctx, 'CERTIFICATE', cx, Y.title, {
            font: `700 ${isFinal ? 72 : 84}px ${SERIF}`,
            color: COLORS.deep,
            tracking: isFinal ? 10 : 11
        });
        trackedText(ctx, 'OF EXCELLENCE', cx, Y.sub, {
            font: `400 ${isFinal ? 25 : 28}px ${SERIF}`,
            color: COLORS.goldInk,
            tracking: isFinal ? 12 : 13
        });

        // ---- who it is for
        trackedText(ctx, 'THE FOLLOWING AWARDS ARE GIVEN TO', cx, Y.awards, {
            font: `400 14px ${SERIF}`,
            color: COLORS.dim,
            tracking: 4.6
        });

        // The name is the one thing that may arrive in Arabic: that is how the
        // student is registered, so it is set in an Arabic face rather than
        // transliterated into something she would not recognise.
        const name = String(data.studentName || '').trim() || '—';
        const nameFamily = hasArabic(name) ? `${SERIF}, ${ARABIC}` : SERIF;
        const nameSize = fitText(ctx, name, W - 320, 54, 700, nameFamily);
        ctx.save();
        ctx.font = `700 ${nameSize}px ${nameFamily}`;
        ctx.fillStyle = COLORS.deep;
        ctx.textAlign = 'center';
        ctx.fillText(name, cx, Y.name);
        ctx.restore();

        ctx.save();
        ctx.strokeStyle = COLORS.gold;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.lineWidth = isFinal ? 2 : 1.2;
        ctx.moveTo(cx - 150, Y.rule);
        ctx.lineTo(cx + 150, Y.rule);
        ctx.stroke();
        ctx.restore();

        // ---- what it was awarded for
        const pct = data.total ? Math.round((data.score / data.total) * 100) : 0;
        const meta = [
            isFinal ? 'Final Exam' : 'Daily Exam',
            data.gradeLabel,
            `Score ${pct}% (${data.score}/${data.total})`,
            data.date || formatDate()
        ].filter(Boolean).join('  \u00b7  ').toUpperCase();
        trackedText(ctx, meta, cx, Y.meta, {
            font: `400 13.5px ${SERIF}`,
            color: COLORS.dim,
            tracking: 2.1
        });

        // ---- the thank-you, in the register of the reference
        const praiseFont = `400 19px ${SERIF}`;
        const lines = wrapLines(ctx, PRAISE, 780, praiseFont);
        ctx.save();
        ctx.font = praiseFont;
        ctx.fillStyle = COLORS.soft;
        ctx.textAlign = 'center';
        lines.forEach((line, i) => ctx.fillText(line, cx, Y.praise + i * 30));
        ctx.restore();

        // ---- signature row
        ctx.save();
        ctx.strokeStyle = COLORS.deep;
        ctx.lineWidth = 1.2;
        // Inset from the edges so the corner sweep never sits on the rule.
        [ [210, 420], [W - 420, W - 210] ].forEach(([x0, x1]) => {
            ctx.beginPath();
            ctx.moveTo(x0, 690);
            ctx.lineTo(x1, 690);
            ctx.stroke();
        });
        ctx.restore();

        trackedText(ctx, 'SUBJECT TEACHER', 315, 720, {
            font: `400 13px ${SERIF}`,
            color: COLORS.dim,
            tracking: 2.4
        });
        trackedText(ctx, 'SCHOOL PRINCIPAL', W - 315, 720, {
            font: `400 13px ${SERIF}`,
            color: COLORS.dim,
            tracking: 2.4
        });

        if (isFinal) {
            // A branch at each end of the signature row.
            drawLaurel(ctx, 196, 670, -1);
            drawLaurel(ctx, W - 196, 670, 1);
        }

        // Her signature, in a script hand, where the reference has its medal.
        // No photo and no name set in type.
        const sign = String(data.teacherName || '').trim() || 'Teacher';
        const signSize = fitText(ctx, sign, 236, 46, 400, SCRIPT);
        ctx.save();
        ctx.font = `400 ${signSize}px ${SCRIPT}`;
        ctx.fillStyle = COLORS.ink;
        ctx.textAlign = 'center';
        ctx.fillText(sign, cx, 682);
        ctx.strokeStyle = COLORS.deep;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx - 95, 692);
        ctx.lineTo(cx + 95, 692);
        ctx.stroke();
        ctx.restore();

        return canvas;
    }

    function fileNameFor(name) {
        const safe = String(name || 'student').trim().replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '-');
        return `EnglishDaily-Certificate-${safe}.png`;
    }

    function download(canvas, name) {
        if (!canvas) return;
        const link = document.createElement('a');
        link.download = fileNameFor(name);
        link.href = canvas.toDataURL('image/png');
        document.body.appendChild(link);
        link.click();
        link.remove();
    }

    window.Certificate = {
        W, H,
        PASS_RATIO: 0.8,
        formatDate,
        build,
        download,
        eligible(score, total) {
            const t = Number(total) || 0;
            return t > 0 && (Number(score) / t) >= 0.8;
        }
    };
})();
