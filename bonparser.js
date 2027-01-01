// Liest die Positionen einer Picnic-Rechnung ("Dein Bon") aus den Textstücken eines PDFs.
// Eingabe: pages = [ [ {s:Text, x:Position links, y:Position von unten, h:Schrifthöhe}, ... ], ... ]
// Das Programm kennt nur dieses eine Layout. Passt eine Rechnung nicht mehr dazu, meldet es das
// über die Summenprüfung (Positionen gegen Zwischensumme) und liefert nichts Erfundenes.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BonParser = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var QTY_MAX_X = 240, DESC_MIN_X = 248, PRICE_MIN_X = 368;
  var MONTHS = { januar: 1, februar: 2, "märz": 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7,
    august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };

  function isNum(s) { return /^\d+$/.test(s); }
  function byYdesc(a, b) { return b.y - a.y || a.x - b.x; }
  function round2(n) { return Math.round(n * 100) / 100; }

  function groupLines(items) {
    var sorted = items.slice().sort(byYdesc), lines = [];
    sorted.forEach(function (it) {
      var last = lines[lines.length - 1];
      if (last && Math.abs(last.y - it.y) < 2.5) {
        last.parts.push(it); last.h = Math.max(last.h, it.h);
      } else lines.push({ y: it.y, parts: [it], h: it.h });
    });
    lines.forEach(function (l) {
      l.parts.sort(function (a, b) { return a.x - b.x; });
      l.s = l.parts.map(function (p) { return p.s.trim(); }).join(" ").replace(/\s+/g, " ").trim();
      l.x = l.parts[0].x;
    });
    return lines;
  }

  // Packungsgröße aus der kleinen Zeile unter dem Namen, z. B. "500g", "2 x 200g", "10er Pack", "1 Stück mind. 300g"
  function parseSize(s) {
    var m, t = s.trim().replace(/^(?:ca\.?|circa|à)\s*/i, "");
    function num(v) { return parseFloat(v.replace(",", ".")); }
    function conv(v, u) {
      u = u.toLowerCase();
      if (u === "kg") return { v: v * 1000, unit: "g" };
      if (u === "g") return { v: v, unit: "g" };
      if (u === "l") return { v: v * 1000, unit: "ml" };
      if (u === "cl") return { v: v * 10, unit: "ml" };
      return { v: v, unit: "ml" };
    }
    if ((m = /^(\d+)\s*x\s*(\d+(?:[.,]\d+)?)\s*(kg|g|ml|cl|l)$/i.exec(t))) {
      var c = conv(num(m[2]), m[3]); return { v: Math.round(c.v * num(m[1]) * 1000) / 1000, unit: c.unit };
    }
    if ((m = /^(\d+(?:[.,]\d+)?)\s*(kg|g|ml|cl|l)$/i.exec(t))) {
      var d = conv(num(m[1]), m[2]); return { v: Math.round(d.v * 1000) / 1000, unit: d.unit };
    }
    if ((m = /^(\d+)\s*er\s*Pack/i.exec(t))) return { v: parseInt(m[1], 10), unit: "Stück" };
    if ((m = /^(\d+)\s*(?:Stück|Stk)\b(.*)$/i.exec(t))) {
      var r = { v: parseInt(m[1], 10), unit: "Stück" }, g = /(\d+(?:[.,]\d+)?)\s*g\b/i.exec(m[2]);
      if (g && r.v === 1) r.gpp = num(g[1]);
      return r;
    }
    return null;
  }

  function isDealText(l, nameX) {
    return l.x - nameX >= 2 || /Rabatt|gratis|jetzt|\bfür\b|Sparaktion|Aktion|%/i.test(l.s);
  }

  // Betrag aus großer Euro-Zahl und kleinen Cent-Ziffern in einer Zeile
  function amountNear(items, y, minX) {
    var toks = items.filter(function (t) { return t.x >= minX && isNum(t.s.trim()) && Math.abs(t.y - y) <= 9; });
    if (!toks.length) return null;
    toks.sort(function (a, b) { return b.h - a.h; });
    var eur = parseInt(toks[0].s.trim(), 10), cent = 0;
    for (var i = 1; i < toks.length; i++) if (/^\d{2}$/.test(toks[i].s.trim())) { cent = parseInt(toks[i].s.trim(), 10); break; }
    return eur + cent / 100;
  }

  function parse(pages) {
    var out = { items: [], date: null, order: null, pfand: 0, zwischen: null, sumRegular: 0, sumOk: null, warnings: [] };

    // Datum und Bestellnummer
    var text = pages.map(function (p) {
      return p.filter(function (t) { return t.s.trim(); }).sort(byYdesc).map(function (t) { return t.s.trim(); }).join(" ");
    }).join(" ");
    var dm = /Lieferung von\s+\S+\s+(\d{1,2})\s+([A-Za-zäöüÄÖÜ]+)\s+(\d{4})/.exec(text);
    if (dm && MONTHS[dm[2].toLowerCase()]) out.date = dm[3] + "-" + ("0" + MONTHS[dm[2].toLowerCase()]).slice(-2) + "-" + ("0" + dm[1]).slice(-2);
    else {
      var dm2 = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(text);
      if (dm2) out.date = dm2[3] + "-" + ("0" + dm2[2]).slice(-2) + "-" + ("0" + dm2[1]).slice(-2);
    }
    var om = /Bestellnr\s*([\d-]+)/.exec(text);
    if (om) out.order = om[1];

    // Bereich der Positionen: nach "Bestellnr", bis zur Zeile "Pfand" (bzw. "Zwischensumme")
    var startPage = 0, startY = Infinity, endPage = -1, endY = -Infinity, endTok = null, k, j;
    for (k = 0; k < pages.length; k++) {
      for (j = 0; j < pages[k].length; j++) {
        if (/^Bestellnr/.test(pages[k][j].s.trim())) { startPage = k; startY = pages[k][j].y - 6; k = pages.length; break; }
      }
    }
    outer:
    for (k = startPage; k < pages.length; k++) {
      for (j = 0; j < pages[k].length; j++) {
        var t = pages[k][j], ts = t.s.trim();
        if (t.x < QTY_MAX_X + 12 && (ts === "Pfand" || ts === "Zwischensumme") && (k > startPage || t.y < startY)) {
          endPage = k; endY = t.y + 10; endTok = t; break outer;
        }
      }
    }
    if (endPage < 0) endPage = pages.length - 1;

    for (k = startPage; k <= endPage; k++) {
      var top = k === startPage ? startY : Infinity, bottom = k === endPage && endY > -Infinity ? endY : -Infinity;
      var region = pages[k].filter(function (t) { return t.s.trim() && t.y < top && t.y > bottom; });
      var desc = region.filter(function (t) { return t.x >= DESC_MIN_X && t.x < PRICE_MIN_X; });
      var qtyT = region.filter(function (t) { return t.x < QTY_MAX_X && isNum(t.s.trim()); });
      var priceT = region.filter(function (t) { return t.x >= PRICE_MIN_X && isNum(t.s.trim()); });
      if (!desc.length) continue;
      var minH = priceT.length ? Math.min.apply(null, priceT.map(function (t) { return t.h; })) : 0;
      var lines = groupLines(desc), nameX = Math.min.apply(null, lines.map(function (l) { return l.x; }));
      var u = Math.max.apply(null, lines.map(function (l) { return l.h; })), pad = 1.2 * u;

      var blocks = [], cur = null;
      lines.forEach(function (l) {
        if (!cur || cur.last.y - l.y > 3 * Math.max(cur.last.h, l.h)) { cur = { lines: [], last: l }; blocks.push(cur); }
        cur.lines.push(l); cur.last = l;
      });

      blocks.forEach(function (b) {
        var yMax = b.lines[0].y + pad, yMin = b.lines[b.lines.length - 1].y - pad;
        var inB = function (t) { return t.y <= yMax && t.y >= yMin; };
        var q = qtyT.filter(inB).sort(byYdesc)[0];
        var pt = priceT.filter(inB);
        var euros = pt.filter(function (t) { return t.h >= 1.3 * minH; }).sort(byYdesc);
        var cents = pt.filter(function (t) { return t.h < 1.3 * minH; }).sort(byYdesc);
        var prices = [];
        for (var i = 0; i < Math.min(euros.length, cents.length); i++) {
          prices.push(round2(parseInt(euros[i].s.trim(), 10) + parseInt(cents[i].s.trim(), 10) / 100));
        }
        var nameParts = [], dealParts = [], size = null, sizeSeen = false;
        b.lines.forEach(function (l) {
          var sz = !sizeSeen ? parseSize(l.s) : null;
          if (sz && !isDealText(l, nameX)) { size = sz; sizeSeen = true; }
          else if (sizeSeen || isDealText(l, nameX)) dealParts.push(l.s);
          else nameParts.push(l.s);
        });
        if (!size && nameParts.length) {
          var tm = /^(.*?)\s+((?:\d+\s*x\s*)?\d+(?:[.,]\d+)?\s*(?:kg|g|ml|cl|l))$/i.exec(nameParts[nameParts.length - 1]);
          if (tm && parseSize(tm[2])) { size = parseSize(tm[2]); nameParts[nameParts.length - 1] = tm[1]; }
        }
        var it = {
          raw: b.lines.map(function (l) { return l.s; }),
          qty: q ? parseInt(q.s.trim(), 10) : 1,
          name: nameParts.join(" ").replace(/\s+/g, " ").trim(),
          size: size ? { v: size.v, unit: size.unit } : null,
          gpp: size && size.gpp ? size.gpp : 0,
          deal: dealParts.join(" · "),
          regular: prices.length ? prices[0] : null,
          final: prices.length ? prices[prices.length - 1] : null,
          flags: []
        };
        if (!q) it.flags.push("menge");
        if (!prices.length || euros.length !== cents.length) it.flags.push("preis");
        if (!size) it.flags.push("groesse");
        if (/\b\d+\s*für\b/i.test(it.deal)) it.flags.push("mengenrabatt");
        if (it.name) out.items.push(it);
      });
    }

    // Summenprüfung: Normalpreise + gezahltes Pfand = Zwischensumme
    if (endPage >= 0 && endY > -Infinity) {
      if (endTok && endTok.s.trim() === "Pfand") out.pfand = amountNear(pages[endPage], endTok.y, PRICE_MIN_X - 20) || 0;
    }
    for (k = endPage; k < pages.length && out.zwischen === null; k++) {
      var zs = pages[k].filter(function (t) { return t.s.trim() === "Zwischensumme"; })[0];
      if (zs) out.zwischen = amountNear(pages[k], zs.y, 340);
    }
    out.items.forEach(function (it) { if (it.regular !== null) out.sumRegular += it.regular; });
    out.sumRegular = round2(out.sumRegular);
    if (out.zwischen !== null) out.sumOk = Math.abs(round2(out.sumRegular + out.pfand) - round2(out.zwischen)) < 0.005;
    if (!out.items.length) out.warnings.push("Keine Positionen gefunden. Das ist wahrscheinlich keine Picnic-Rechnung im bekannten Format.");
    return out;
  }

  function normKey(s) { return String(s).trim().toLowerCase().replace(/\s+/g, " "); }
  // Lockerer Schlüssel: gleiche Artikel trotz kleiner Schreibunterschiede (Größenangaben, Satzzeichen, Groß-/Kleinschreibung)
  function looseKey(s) {
    return String(s).toLowerCase().replace(/ß/g, "ss")
      .replace(/\d+(?:[.,]\d+)?\s*(?:x\s*\d+(?:[.,]\d+)?\s*)?(?:kg|g|ml|l|cl|stück|stk|er)\b/g, " ")
      .replace(/[^a-z0-9äöüé]+/g, " ").trim();
  }
  // Kennung einer Rechnung: Bestellnummer, sonst Datum und Summe
  function bonId(b) { return b.order || ("d" + (b.date || "?") + "-" + Math.round((b.sumRegular || 0) * 100)); }

  // Fasst die Positionen mehrerer Rechnungen nach Artikelname zusammen. Neueste Käufe zuerst.
  function groupProducts(bons) {
    var map = {}, list = [];
    bons.forEach(function (b) {
      b.items.forEach(function (it) {
        var k = looseKey(it.name) || normKey(it.name), g = map[k];
        if (!g) { g = map[k] = { key: normKey(it.name), keys: [], product: it.name, occ: [] }; list.push(g); }
        var nk = normKey(it.name); if (g.keys.indexOf(nk) < 0) g.keys.push(nk);
        g.occ.push({ name: it.name, bon: bonId(b), date: b.date || "", qty: it.qty, size: it.size, gpp: it.gpp, regular: it.regular,
          final: it.final, deal: it.deal, flags: it.flags, raw: it.raw });
      });
    });
    list.forEach(function (g) {
      g.occ.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
      g.latest = g.occ[0];
      g.product = g.latest.name; // Name der jüngsten Rechnung
      g.key = normKey(g.product);
      g.priceOcc = g.occ.filter(function (o) { return o.regular !== null; })[0] || null;
      g.sizeOcc = g.occ.filter(function (o) { return o.size; })[0] || null;
    });
    return list;
  }

  return { parse: parse, parseSize: parseSize, groupProducts: groupProducts, bonId: bonId, normKey: normKey, looseKey: looseKey };
});
