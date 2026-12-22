// PVA SPORT · Aviso por WhatsApp cuando un cliente acepta una cotización.
// Se pega en un Cloudflare Worker. Necesita dos variables secretas en el Worker:
//   TELEFONO : tu número con código de país, ej. +56938721239
//   APIKEY   : la clave que te envía CallMeBot
// Este archivo no contiene ninguna clave: puede estar público sin riesgo.

const ORIGENES = ["https://pvasport.github.io"]; // sitios autorizados a enviar avisos
const MAX = { nombre: 80, equipo: 80, email: 120, tel: 15, resumen: 900, agenda: 120 };

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get("Origin") || "";
    const permitido = ORIGENES.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": permitido ? origin : ORIGENES[0],
      "Access-Control-Allow-Methods": "POST, OPTIONS",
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

    if (req.method === "GET") {
      const u = new URL(req.url);
      // Prueba manual: abre .../prueba?clave=TU_APIKEY en el navegador para enviarte un mensaje de prueba
      if (u.pathname === "/prueba") {
        if (!env.APIKEY || u.searchParams.get("clave") !== env.APIKEY) return resp(403, { error: "Clave incorrecta" });
        try { return resp(200, { telefono: env.TELEFONO, ...(await callmebot("✅ Prueba de avisos PVA SPORT")) }); }
        catch { return resp(502, { error: "No se pudo contactar a CallMeBot" }); }
      }
      return resp(200, { ok: true, servicio: "Avisos PVA SPORT", configurado: !!(env.TELEFONO && env.APIKEY) });
    }
    if (req.method !== "POST") return resp(405, { error: "Método no permitido" });
    if (!permitido) return resp(403, { error: "Origen no permitido" });
    if (!env.TELEFONO || !env.APIKEY) return resp(500, { error: "Faltan TELEFONO o APIKEY en el Worker" });

    let d;
    try { d = await req.json(); } catch { return resp(400, { error: "Datos inválidos" }); }

    // Limpieza: texto plano, sin caracteres de control, con largo máximo
    const t = (v, n) => String(v ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
    const codigo = t(d.codigo, 20), nombre = t(d.nombre, MAX.nombre), equipo = t(d.equipo, MAX.equipo);
    const email = t(d.email, MAX.email), tel = t(d.tel, MAX.tel).replace(/\D/g, "");
    const resumen = t(d.resumen, MAX.resumen), agenda = t(d.agenda, MAX.agenda);

    if (t(d.web, 50)) return resp(200, { ok: true });                    // trampa para robots: se ignora en silencio
    if (!/^PVA-\d{6}-[A-Z0-9]{4}$/.test(codigo) || !nombre || !resumen) return resp(400, { error: "Faltan datos" });

    // Límite simple: 1 aviso por minuto por conexión y por código
    const cache = caches.default;
    const ip = req.headers.get("CF-Connecting-IP") || "x";
    const claves = [`https://limite.pva/ip/${ip}`, `https://limite.pva/codigo/${codigo}`].map(u => new Request(u));
    for (const k of claves) if (await cache.match(k)) return resp(429, { error: "Espera un momento antes de volver a enviar" });
    ctx.waitUntil(Promise.all(claves.map(k => cache.put(k, new Response("1", { headers: { "Cache-Control": "max-age=60" } })))));

    const msg = [
      "🎥 *Nueva cotización aceptada*",
      `*${codigo}*`,
      "",
      `👤 ${nombre}${equipo ? " · " + equipo : ""}`,
      tel ? `📱 +${tel}` : "",
      tel ? `💬 Responder: https://wa.me/${tel}` : "",
      email ? `✉️ ${email}` : "",
      "",
      resumen,
      "",
      agenda ? `📅 ${agenda}` : "",
    ].filter((l, i, a) => l !== "" || (a[i - 1] !== "" && i < a.length - 1)).join("\n");

    try {
      const r = await callmebot(msg);
      if (!r.ok) return resp(502, { error: "CallMeBot no envió el mensaje", detalle: r.respuesta });
      return resp(200, { ok: true });
    } catch {
      return resp(502, { error: "No se pudo contactar a CallMeBot" });
    }
  },
};
