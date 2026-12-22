// PVA SPORT · Aviso por WhatsApp cuando un cliente acepta una cotización.
// Se pega en un Cloudflare Worker. Variables secretas del Worker:
//   TELEFONO         : tu número con código de país, ej. +56938721239
//   APIKEY           : la clave que te envía CallMeBot
//   TURNSTILE_SECRET : (recomendado) clave secreta de Cloudflare Turnstile, para bloquear robots
// Este archivo no contiene ninguna clave: puede estar público sin riesgo.

const ORIGENES = ["https://pvasport.github.io"]; // sitios autorizados a enviar avisos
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
const iguales = (a, b) => { a = String(a); b = String(b); let x = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) x |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return x === 0; };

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
        const ipP = req.headers.get("CF-Connecting-IP") || "x";
        if (await lleno("prueba-fallos", LIMITES.pruebaTotalHora)) return resp(429, { error: "Prueba bloqueada por intentos fallidos. Espera una hora." });
        if (!(await contar("prueba-ip/" + ipP, LIMITES.pruebaIpHora, 3600))) return resp(429, { error: "Demasiados intentos. Espera una hora." });
        if (!env.APIKEY || !iguales(u.searchParams.get("clave") || "", env.APIKEY)) {
          if (!(await contar("prueba-fallos", LIMITES.pruebaTotalHora, 3600))) return resp(429, { error: "Prueba bloqueada por intentos fallidos. Espera una hora." });
          return resp(403, { error: "Clave incorrecta" });
        }
        try { return resp(200, { telefono: env.TELEFONO, ...(await callmebot("✅ Prueba de avisos PVA SPORT")) }); }
        catch { return resp(502, { error: "No se pudo contactar a CallMeBot" }); }
      }
      return resp(200, { ok: true, servicio: "Avisos PVA SPORT", configurado: !!(env.TELEFONO && env.APIKEY), antirobots: !!env.TURNSTILE_SECRET });
    }
    if (req.method !== "POST") return resp(405, { error: "Método no permitido" });
    if (!permitido) return resp(403, { error: "Origen no permitido" });
    if (!env.TELEFONO || !env.APIKEY) return resp(500, { error: "Faltan TELEFONO o APIKEY en el Worker" });

    let d;
    try { d = await req.json(); } catch { return resp(400, { error: "Datos inválidos" }); }

    // Limpieza: texto plano, sin caracteres de control, con largo máximo
    const t = (v, n) => String(v ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
    const codigo = t(d.codigo, 20), nombre = t(d.nombre, MAX.nombre), equipo = t(d.equipo, MAX.equipo);
    const tel = t(d.tel, MAX.tel).replace(/\D/g, "");
    const resumen = t(d.resumen, MAX.resumen), agenda = t(d.agenda, MAX.agenda), cancha = t(d.cancha, MAX.cancha);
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

    const msg = [
      "🎥 *Nueva cotización aceptada*",
      `*${codigo}*`,
      "",
      `👤 ${nombre}${equipo ? " · " + equipo : ""}`,
      tel ? `📱 +${tel}` : "",
      tel ? `💬 Responder: https://wa.me/${tel}` : "",
      "",
      resumen,
      "",
      agenda ? `✅ ${agenda}` : "",
      calendario ? `🗓️ Agregar a tu calendario: ${calendario}` : "",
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
