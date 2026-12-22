// PVA SPORT · Aviso por WhatsApp cuando un cliente acepta una cotización.
// Se pega en un Cloudflare Worker. Variables secretas del Worker:
//   TELEFONO         : tu número con código de país, ej. +56938721239
//   APIKEY           : la clave que te envía CallMeBot
//   TURNSTILE_SECRET : (recomendado) clave secreta de Cloudflare Turnstile, para bloquear robots
//   RESEND_KEY + EMAIL : (opcional) clave de Resend y tu correo, para recibir también los avisos por email
// Base de datos (opcional, para el contador de visitas): un enlace D1 llamado DB
// Este archivo no contiene ninguna clave: puede estar público sin riesgo.

const ORIGENES = ["https://pvasport.github.io"]; // sitios autorizados a enviar avisos
const SITIO = "https://pvasport.github.io";       // de aquí se leen tus precios reales (config.json)
const MAX_BYTES = 8000;                            // tamaño máximo de una solicitud
const MAX = { nombre: 80, equipo: 80, tel: 15, resumen: 1000, agenda: 120, cancha: 120 };
const LIMITES = {
  ipMinuto: 1,      // avisos por minuto desde una misma conexión
  ipHora: 5,        // avisos por hora desde una misma conexión
  totalHora: 30,    // avisos por hora en total (protege tu WhatsApp de una avalancha)
  pruebaIpHora: 5,  // intentos de /prueba por hora desde una misma conexión
  pruebaTotalHora: 20, // intentos fallidos de /prueba por hora en total
};
const TIEMPO_MINIMO = 2500; // ms: un humano tarda más que esto en llenar el formulario

// Contador en la caché del Worker: devuelve false si ya se alcanzó el límite
async function contar(clave, limite, segundos) {
  const cache = caches.default, req = new Request("https://limite.pva/" + clave);
  const previo = await cache.match(req);
  const ahora = Date.now();
  let n = 0, vence = ahora + segundos * 1000;
  if (previo) { try { ({ n, vence } = await previo.json()); } catch {} }
  if (vence <= ahora) { n = 0; vence = ahora + segundos * 1000; }
  if (n >= limite) return false;
  const resto = Math.max(1, Math.ceil((vence - ahora) / 1000));
  await cache.put(req, new Response(JSON.stringify({ n: n + 1, vence }), { headers: { "Cache-Control": `max-age=${resto}` } }));
  return true;
}
// Lee un contador sin sumar: true si ya alcanzó el límite
async function lleno(clave, limite) {
  const r = await caches.default.match(new Request("https://limite.pva/" + clave));
  if (!r) return false;
  try { const { n, vence } = await r.json(); return vence > Date.now() && n >= limite; } catch { return false; }
}
// Recalcula el total con tus precios publicados, igual que el cotizador. Devuelve null si la selección no existe.
async function precioOficial(sel, hora) {
  const r = await fetch(`${SITIO}/config.json?v=${Date.now()}`, { cf: { cacheTtl: 30 } });
  if (!r.ok) return null;
  const Q = (await r.json()).cotizador || {};
  const num = v => (v === "" || v == null || isNaN(+v)) ? null : +v;
  const low = s => String(s ?? "").trim().toLowerCase();
  const du = (Q.duraciones || []).find(d => num(d.minutos) === num(sel?.minutos) && num(d.valor) != null);
  const p = (Q.planes || []).find(x => x.nombre && x.nombre === sel?.plan);
  if (!du || !p) return null;
  const solo = (du.soloPlanes || []).map(low).filter(Boolean);
  if (solo.length && !solo.includes(low(p.nombre))) return null;
  const n = Math.max(1, Math.min(50, parseInt(sel.n) || 1));
  const pedidos = Array.isArray(sel.extras) ? sel.extras.map(String) : [];
  const extras = (Q.extras || []).filter(e => e.nombre && num(e.valor) != null && pedidos.includes(e.nombre)
    && !(e.incluidoEn || []).some(x => low(x) === low(p.nombre)));
  const z = (Q.zonas || []).find(x => x.nombre && x.nombre === sel.zona);
  const hs = (Q.horarios || []).filter(x => x.nombre);
  let h;
  if (hs.length && hs.every(x => /^\d{2}:\d{2}$/.test(x.desde || ""))) {
    const hv = /^\d{2}:\d{2}$/.test(hora || "") ? hora : "12:00"; let best = -1;
    hs.forEach((x, i) => { if (x.desde <= hv && (best < 0 || x.desde >= hs[best].desde)) best = i; });
    h = hs[best < 0 ? 0 : best];
  } else h = hs.find(x => x.nombre === sel.horario) || hs[0];
  let porPartido = 0, fijo = 0;
  extras.forEach(e => { if (e.tipo === "fijo") fijo += +e.valor; else porPartido += +e.valor; });
  const zr = num(z?.recargo), hr = num(h?.recargo);
  const sub = (+du.valor + (num(p.adicional) || 0) + porPartido + (zr || 0) + (hr || 0)) * n + fijo;
  const d = (Q.descuentos || []).filter(x => num(x.desde) && num(x.porcentaje)).sort((a, b) => b.desde - a.desde).find(x => n >= x.desde);
  return { total: sub - (d ? Math.round(sub * d.porcentaje / 100 / 100) * 100 : 0), convenir: (z && zr == null) || (h && hr == null) };
}
const clp = v => "$" + Math.round(v).toLocaleString("es-CL");
// Quita enlaces de los textos libres para que nadie pueda colarte un link engañoso en el aviso
const sinLinks = s => s.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[enlace eliminado]");
// ---- Contador de visitas (Cloudflare D1) ----
const PAGINAS = ["inicio", "links"];
const BOTS = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|discord|curl|wget|python|headless|lighthouse|monitor/i;
const hoyChile = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
let tablaLista = false;
async function tabla(db) {
  if (tablaLista) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS visitas (pagina TEXT NOT NULL, dia TEXT NOT NULL, vistas INTEGER NOT NULL DEFAULT 0, unicos INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (pagina, dia))").run();
  tablaLista = true;
}
async function totales(db) {
  const { results } = await db.prepare("SELECT pagina, SUM(vistas) AS vistas, SUM(unicos) AS unicos, SUM(CASE WHEN dia = ? THEN vistas ELSE 0 END) AS hoy FROM visitas GROUP BY pagina").bind(hoyChile()).all();
  const r = {}; for (const p of PAGINAS) r[p] = { vistas: 0, unicos: 0, hoy: 0 };
  for (const x of results || []) if (r[x.pagina]) r[x.pagina] = { vistas: x.vistas || 0, unicos: x.unicos || 0, hoy: x.hoy || 0 };
  return r;
}
// ---- Aviso por correo (Resend) ----
const html = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
async function correo(env, { asunto, texto, cuerpo, adjunto }) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${env.RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: "PVA SPORT <onboarding@resend.dev>", to: [env.EMAIL], subject: asunto, text: texto, html: cuerpo, ...(adjunto ? { attachments: [adjunto] } : {}) }),
  });
  if (!r.ok) console.log("Resend:", r.status, (await r.text()).slice(0, 200));
  return r.ok;
}
const b64 = s => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const iguales = (a, b) => { a = String(a); b = String(b); let x = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) x |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return x === 0; };

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get("Origin") || "";
    const permitido = ORIGENES.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": permitido ? origin : ORIGENES[0],
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    const resp = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const callmebot = async msg => {
      const url = "https://api.callmebot.com/whatsapp.php?phone=" + encodeURIComponent(env.TELEFONO)
        + "&text=" + encodeURIComponent(msg) + "&apikey=" + encodeURIComponent(env.APIKEY);
      const r = await fetch(url);
      // CallMeBot puede responder 200 aunque haya un error: se revisa el texto de la respuesta
      const texto = (await r.text()).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
      const error = !r.ok || /invalid|error|not (yet )?activ|wrong|denied|blocked|limit/i.test(texto);
      return { ok: !error, estado: r.status, respuesta: texto };
    };

    const ruta = new URL(req.url).pathname;

    // Registrar una visita: POST /visita {"pagina":"inicio"|"links","nuevo":true|false}
    if (ruta === "/visita" && req.method === "POST") {
      if (!permitido) return resp(403, { error: "Origen no permitido" });
      if (!env.DB) return resp(503, { error: "Falta la base de datos (enlace DB)" });
      let v = {}; try { const tx = await req.text(); if (tx.length > 300) return resp(413, { error: "Solicitud demasiado grande" }); v = JSON.parse(tx || "{}"); } catch {}
      const pagina = PAGINAS.includes(v?.pagina) ? v.pagina : null;
      if (!pagina) return resp(400, { error: "Página inválida" });
      await tabla(env.DB);
      const ipV = req.headers.get("CF-Connecting-IP") || "x";
      // Se cuenta una visita por conexión y página cada 30 minutos (recargar no infla el contador); robots no cuentan
      const cuenta = !BOTS.test(req.headers.get("User-Agent") || "") && (await contar(`visita/${pagina}/${ipV}`, 1, 1800));
      if (cuenta) await env.DB.prepare("INSERT INTO visitas (pagina, dia, vistas, unicos) VALUES (?1, ?2, 1, ?3) ON CONFLICT (pagina, dia) DO UPDATE SET vistas = vistas + 1, unicos = unicos + ?3")
        .bind(pagina, hoyChile(), v.nuevo === true ? 1 : 0).run();
      return resp(200, { contada: !!cuenta, ...(await totales(env.DB))[pagina] });
    }
    // Consultar visitas: GET /visitas (totales) · GET /visitas?dias=90 (detalle por día) · GET /visitas?todo=1 (todo el histórico)
    if (ruta === "/visitas" && req.method === "GET") {
      if (!env.DB) return resp(503, { error: "Falta la base de datos (enlace DB)" });
      await tabla(env.DB);
      const q = new URL(req.url).searchParams;
      const out = { paginas: await totales(env.DB), hoy: hoyChile() };
      if (q.get("todo") === "1" || q.get("dias")) {
        const desde = q.get("todo") === "1" ? "0000-00-00" : new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date(Date.now() - Math.min(3650, Math.max(1, parseInt(q.get("dias")) || 30)) * 864e5));
        out.dias = (await env.DB.prepare("SELECT dia, pagina, vistas, unicos FROM visitas WHERE dia >= ? ORDER BY dia, pagina").bind(desde).all()).results || [];
      }
      return resp(200, out);
    }

    if (req.method === "GET") {
      const u = new URL(req.url);
      // Prueba manual: abre .../prueba?clave=TU_APIKEY en el navegador para enviarte un mensaje de prueba
      if (u.pathname === "/prueba") {
        const ipP = req.headers.get("CF-Connecting-IP") || "x";
        if (await lleno("prueba-fallos", LIMITES.pruebaTotalHora)) return resp(429, { error: "Prueba bloqueada por intentos fallidos. Espera una hora." });
        if (!(await contar("prueba-ip/" + ipP, LIMITES.pruebaIpHora, 3600))) return resp(429, { error: "Demasiados intentos. Espera una hora." });
        if (!env.APIKEY || !iguales(u.searchParams.get("clave") || "", env.APIKEY)) {
          if (!(await contar("prueba-fallos", LIMITES.pruebaTotalHora, 3600))) return resp(429, { error: "Prueba bloqueada por intentos fallidos. Espera una hora." });
          return resp(403, { error: "Clave incorrecta" });
        }
        let wa = {}, mail = null;
        try { wa = await callmebot("✅ Prueba de avisos PVA SPORT"); } catch { wa = { ok: false, respuesta: "No se pudo contactar a CallMeBot" }; }
        if (env.RESEND_KEY && env.EMAIL) { try { mail = await correo(env, { asunto: "✅ Prueba de avisos PVA SPORT", texto: "Si lees esto, los avisos por correo funcionan.", cuerpo: "<p>✅ Si lees esto, los avisos por correo de <b>PVA SPORT</b> funcionan.</p>" }); } catch { mail = false; } }
        return resp(200, { telefono: env.TELEFONO, whatsapp: wa, correo: mail === null ? "no configurado" : mail ? "enviado" : "falló" });
      }
      return resp(200, { ok: true, servicio: "Avisos PVA SPORT", configurado: !!(env.TELEFONO && env.APIKEY), antirobots: !!env.TURNSTILE_SECRET, visitas: !!env.DB, correo: !!(env.RESEND_KEY && env.EMAIL) });
    }
    if (req.method !== "POST") return resp(405, { error: "Método no permitido" });
    if (!permitido) return resp(403, { error: "Origen no permitido" });
    if (!env.TELEFONO || !env.APIKEY) return resp(500, { error: "Faltan TELEFONO o APIKEY en el Worker" });

    if (Number(req.headers.get("Content-Length") || 0) > MAX_BYTES) return resp(413, { error: "Solicitud demasiado grande" });
    let d;
    try { const texto = await req.text(); if (texto.length > MAX_BYTES) return resp(413, { error: "Solicitud demasiado grande" }); d = JSON.parse(texto); }
    catch { return resp(400, { error: "Datos inválidos" }); }
    if (!d || typeof d !== "object" || Array.isArray(d)) return resp(400, { error: "Datos inválidos" });

    // Limpieza: texto plano, sin caracteres de control, con largo máximo
    const t = (v, n) => String(v ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
    const codigo = t(d.codigo, 20), nombre = sinLinks(t(d.nombre, MAX.nombre)), equipo = sinLinks(t(d.equipo, MAX.equipo));
    const tel = t(d.tel, MAX.tel).replace(/\D/g, "");
    const resumen = sinLinks(t(d.resumen, MAX.resumen)), agenda = t(d.agenda, MAX.agenda), cancha = sinLinks(t(d.cancha, MAX.cancha));
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(d.fecha) ? d.fecha : "", hora = /^\d{2}:\d{2}$/.test(d.hora) ? d.hora : "";
    const duracion = Math.min(300, Math.max(30, Number(d.duracion) || 90));

    // Trampas para robots: campo oculto lleno o formulario enviado demasiado rápido → se ignora en silencio
    if (t(d.web, 50) || !(Number(d.t) >= TIEMPO_MINIMO)) return resp(200, { ok: true });
    if (!/^PVA-\d{6}-[A-Z0-9]{4}$/.test(codigo) || !nombre || !resumen) return resp(400, { error: "Faltan datos" });

    const ip = req.headers.get("CF-Connecting-IP") || "x";

    // Verificación "no soy un robot" (Cloudflare Turnstile), si está configurada
    if (env.TURNSTILE_SECRET) {
      const token = t(d.turnstile, 2048);
      if (!token) return resp(403, { error: "verificacion", detalle: "Falta la verificación anti-robots" });
      const f = new FormData();
      f.append("secret", env.TURNSTILE_SECRET); f.append("response", token); f.append("remoteip", ip);
      let v = {};
      try { v = await (await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: f })).json(); } catch {}
      if (!v.success) return resp(403, { error: "verificacion", detalle: "No se pudo verificar que eres una persona" });
    }

    // Límites de envío por conexión, por código y en total
    if (!(await contar("codigo/" + codigo, 1, 600))) return resp(429, { error: "Esta cotización ya fue enviada" });
    if (!(await contar("ip-min/" + ip, LIMITES.ipMinuto, 60)) || !(await contar("ip-hora/" + ip, LIMITES.ipHora, 3600)))
      return resp(429, { error: "Espera un momento antes de volver a enviar" });
    if (!(await contar("total-hora", LIMITES.totalHora, 3600))) return resp(429, { error: "Demasiadas solicitudes, intenta más tarde" });

    // Link para agregar el partido a tu Google Calendar (hora de Chile)
    let calendario = "";
    if (fecha && hora) {
      const ini = new Date(`${fecha}T${hora}:00Z`), fin = new Date(ini.getTime() + duracion * 6e4);
      const f = x => x.toISOString().replace(/[-:]/g, "").slice(0, 15);
      calendario = "https://calendar.google.com/calendar/render?" + new URLSearchParams({
        action: "TEMPLATE", text: `PVA SPORT · ${equipo || nombre}`, dates: `${f(ini)}/${f(fin)}`, ctz: "America/Santiago",
        location: cancha, details: `Cotización ${codigo} · ${nombre}${tel ? " · +" + tel : ""}` });
    }

    // Control del precio: se recalcula con tus precios publicados (el total que llega del navegador podría estar alterado)
    let control = "⚠️ No se pudo verificar el total: revísalo antes de confirmar";
    try {
      const of = await precioOficial(d.sel || {}, hora);
      const enviado = Number(d.sel?.total);
      if (of && enviado === of.total) control = `✅ Total verificado con tus precios: ${clp(of.total)}${of.convenir ? " + a convenir" : ""}`;
      else if (of) control = `⚠️ ALERTA: el cliente vio ${isFinite(enviado) ? clp(enviado) : "otro valor"}, pero con tus precios son ${clp(of.total)}. Revisa antes de confirmar`;
    } catch {}

    const msg = [
      "🎥 *Nueva cotización aceptada*",
      `*${codigo}*`,
      "",
      `👤 ${nombre}${equipo ? " · " + equipo : ""}`,
      tel ? `📱 +${tel}` : "",
      tel ? `💬 Responder: https://wa.me/${tel}` : "",
      "",
      resumen,
      control,
      "",
      agenda ? `✅ ${agenda}` : "",
      calendario ? `🗓️ Agregar a tu calendario: ${calendario}` : "",
    ].filter((l, i, a) => l !== "" || (a[i - 1] !== "" && i < a.length - 1)).join("\n");

    // Correo con el mismo contenido, botones y un archivo de calendario adjunto
    const envios = [callmebot(msg).then(r => { if (!r.ok) console.log("CallMeBot:", r.respuesta); return r.ok; })];
    if (env.RESEND_KEY && env.EMAIL) {
      const fechaTxt = (resumen.split("\n").find(l => l.startsWith("Fecha:")) || "").replace("Fecha: ", "");
      let adjunto = null;
      if (fecha && hora) {
        const f = x => x.toISOString().replace(/[-:]/g, "").slice(0, 15);
        const ini = new Date(`${fecha}T${hora}:00Z`), fin = new Date(ini.getTime() + duracion * 6e4);
        const e = s => String(s).replace(/[\\;,]/g, m => "\\" + m).replace(/\n/g, "\\n");
        const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PVA SPORT//Avisos//ES", "METHOD:PUBLISH", "BEGIN:VEVENT",
          `UID:${codigo}@pvasport.github.io`, `DTSTAMP:${f(new Date())}Z`, `DTSTART;TZID=America/Santiago:${f(ini)}`, `DTEND;TZID=America/Santiago:${f(fin)}`,
          `SUMMARY:${e("PVA SPORT · " + (equipo || nombre))}`, `LOCATION:${e(cancha)}`, `DESCRIPTION:${e(`Cotización ${codigo}\n${nombre}${tel ? " · +" + tel : ""}\n\n${resumen}`)}`,
          "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Transmisión PVA SPORT", "TRIGGER:-P1D", "END:VALARM",
          "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Transmisión PVA SPORT", "TRIGGER:-PT2H", "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
        adjunto = { filename: `partido-${codigo}.ics`, content: b64(ics) };
      }
      const boton = (href, txt, color) => `<a href="${html(href)}" style="display:inline-block;background:${color};color:#fff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:8px;margin:4px 6px 4px 0">${txt}</a>`;
      const filas = resumen.split("\n").map(l => `<tr><td style="padding:4px 0;border-bottom:1px solid #eee">${html(l)}</td></tr>`).join("");
      const alerta = control.startsWith("✅") ? "#1d7a3a" : "#a00101";
      const cuerpo = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#0e0e10">
        <div style="background:#0e0e10;color:#fff;padding:18px 20px;border-radius:12px 12px 0 0"><b style="font-size:20px">🎥 Nueva cotización aceptada</b><br><span style="color:#d4161c;font-weight:700">${html(codigo)}</span></div>
        <div style="border:1px solid #e3ded8;border-top:0;padding:18px 20px;border-radius:0 0 12px 12px">
          <p style="font-size:16px;margin:0 0 6px"><b>👤 ${html(nombre)}</b>${equipo ? " · " + html(equipo) : ""}</p>
          ${tel ? `<p style="margin:0 0 14px">📱 +${html(tel)}</p>` : ""}
          <table style="width:100%;border-collapse:collapse;font-size:14px">${filas}</table>
          <p style="color:${alerta};font-weight:700;margin:14px 0">${html(control)}</p>
          ${tel ? boton(`https://wa.me/${tel}`, "💬 Responder por WhatsApp", "#25d366") : ""}${calendario ? boton(calendario, "🗓️ Agregar a Google Calendar", "#a00101") : ""}
          ${adjunto ? `<p style="color:#5f5a55;font-size:12px;margin-top:14px">Adjunto va el archivo del partido para tu calendario (iPhone, Outlook, Android), con recordatorios 1 día y 2 horas antes.</p>` : ""}
        </div></div>`;
      envios.push(correo(env, { asunto: `🎥 Nueva cotización ${codigo}${fechaTxt ? " · " + fechaTxt : ""}`, texto: msg, cuerpo, adjunto }).catch(() => false));
    }
    const [okWa, okMail] = await Promise.all(envios.map(p => p.catch(() => false)));
    // Basta con que llegue por uno de los dos canales
    if (okWa || okMail) return resp(200, { ok: true, whatsapp: !!okWa, ...(envios.length > 1 ? { correo: !!okMail } : {}) });
    return resp(502, { error: "No se pudo enviar el aviso" });
  },
};
