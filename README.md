# PVA SPORT · Sitio web

Sitio estático de PVA SPORT (streaming deportivo de fútbol amateur, Viña del Mar), listo para GitHub Pages.

## Estructura
- `index.html`: diseño del sitio. Lee su contenido desde `config.json`.
- `config.json`: todos los textos, planes, partidos, auspiciadores y datos de contacto.
- `links.html`: página de enlaces para la bio de Instagram (WhatsApp Business, redes y sitio).
- `cotizar.html`: cotizador en línea; el cliente elige fecha, hora y cancha, te llega el aviso por WhatsApp con un link para agregarlo a tu Google Calendar, y el cliente puede agregar el partido a su calendario (Google o archivo .ics con recordatorios 1 día y 2 horas antes).
- `admin.html`: panel de control privado para editar `config.json` desde el navegador.
- `img/`: logos y favicon. Los logos de auspiciadores subidos desde el panel quedan en `img/auspiciadores/`.

## Panel de control
Entra a `/admin.html` con una llave de GitHub (fine-grained token) creada por el dueño del repositorio,
con acceso solo a `pvasport.github.io` y permiso **Contents: Read and write**. El panel verifica que la llave
pertenezca a la cuenta dueña del sitio. Cada guardado queda como un commit, así que cualquier cambio se
puede revertir desde el historial de GitHub.

## Paleta (tomada del logo)
| Color | Hex |
|---|---|
| Negro PVA | `#0e0e10` |
| Rojo PVA | `#a00101` |
| Rojo acento (sobre negro) | `#d4161c` |
| Blanco hueso | `#f6f4f1` |
| Gris cálido | `#8a8580` |

## Aviso por WhatsApp (Cloudflare Worker + CallMeBot)
Cuando un cliente acepta una cotización, `cotizar.html` envía los datos a un Cloudflare Worker
(`cloudflare/worker.js`), que te manda un WhatsApp con CallMeBot. Las claves viven solo en el Worker.

1. CallMeBot: agrega a tus contactos el número que indica callmebot.com, envíale
   "I allow callmebot to send me messages" y guarda la clave (apikey) que te responde.
2. Cloudflare: crea una cuenta gratis → Workers → Create → "Hello World" → Deploy → Edit code,
   pega `cloudflare/worker.js` y Deploy.
3. En el Worker: Settings → Variables and Secrets → agrega como *Secret*
   `TELEFONO` (ej. +56938721239) y `APIKEY` (la clave de CallMeBot).
4. Copia la dirección del Worker (…workers.dev) y pégala en el panel → Cotizador →
   "Link del aviso por WhatsApp". Al abrirla en el navegador debe decir `"configurado": true`.

### Protección anti-robots
- `cotizar.html` envía el tiempo que tardó el cliente y un campo trampa; el Worker ignora envíos de menos de 2,5 s.
- Límites del Worker: 1 aviso por minuto y 5 por hora por conexión, 30 por hora en total, y cada cotización una sola vez.
- `/prueba` admite 5 intentos por hora por conexión y se bloquea por una hora tras 20 claves incorrectas.
- Cloudflare Turnstile (opcional, recomendado): crea un widget para `pvasport.github.io`, pon la *Site Key* en el panel
  (Cotizador → Clave pública anti-robots) y la *Secret Key* en el Worker como secreto `TURNSTILE_SECRET`.
  Primero la Site Key en el panel y después el secreto en el Worker.

## Contador de visitas (Cloudflare D1)
El sitio (`inicio`) y la página de enlaces (`links`) registran visitas en `POST /visita` del Worker, que las guarda
en una base D1 (tabla `visitas`: página, día, vistas, únicos). Una visita por conexión y página cada 30 minutos; los robots no cuentan.
- Panel → pestaña Visitas: totales, últimos 30 días, descarga CSV y respaldo en `backups/visitas.json` (automático cada 7 días al abrir el panel).
- Configuración: Cloudflare → Storage & Databases → D1 → Create (`pva-visitas`); en el Worker: Bindings → Add binding → D1 database, nombre `DB`.

## Aviso por correo (Resend)
Además del WhatsApp, el Worker envía el aviso por correo si tiene los secretos `RESEND_KEY` (clave de resend.com)
y `EMAIL` (el correo de tu cuenta Resend). Incluye botones para responder por WhatsApp y agregar a Google Calendar,
y un archivo .ics adjunto. Basta con que llegue por uno de los dos canales.
