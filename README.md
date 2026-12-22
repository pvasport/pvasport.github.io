# PVA SPORT · Sitio web

Sitio estático de PVA SPORT (streaming deportivo de fútbol amateur, Viña del Mar), listo para GitHub Pages.

## Estructura
- `index.html`: diseño del sitio. Lee su contenido desde `config.json`.
- `config.json`: todos los textos, planes, partidos, auspiciadores y datos de contacto.
- `links.html`: página de enlaces para la bio de Instagram (WhatsApp Business, redes y sitio).
- `cotizar.html`: cotizador en línea; al aceptar, el cliente agenda en Cal.com (o por WhatsApp si no hay link) con la cotización escrita.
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
