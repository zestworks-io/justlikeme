<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
Tus agentes, trabajando igual que tú.<br>Aprende los estándares que repites una y otra vez a tus agentes de programación y los escribe donde todos los agentes los leen.
</h3>

<p align="center">
  <a href="LICENSE"><img alt="Licencia: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="Versión" src="https://img.shields.io/badge/version-0.2.0-informational"></a>
  <a href="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="macOS · Windows · Linux" src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey">
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white">
  <img alt="Local primero" src="https://img.shields.io/badge/data-local--first-success">
  <a href="CONTRIBUTING.md"><img alt="Se aceptan PR" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
</p>

<p align="center">
| <a href="#inicio-rápido"><b>Inicio rápido</b></a> | <a href="#cómo-funciona"><b>Cómo funciona</b></a> | <a href="#instalación"><b>Instalación</b></a> | <a href="#privacidad"><b>Privacidad</b></a> | <a href="#línea-de-comandos"><b>Línea de comandos</b></a> | <a href="docs/user-guide.md"><b>Guía de uso (en inglés)</b></a> | <a href="docs/dev-guide.md"><b>Guía para desarrolladores (en inglés)</b></a> | <a href="ARCHITECTURE.md"><b>Arquitectura</b></a> | <a href="CONTRIBUTING.md"><b>Contribuir</b></a> |
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <b>Español</b></p>

JustLikeMe lee lo que les has dicho a Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline y Antigravity en tu equipo, encuentra las instrucciones que repites una y otra vez (cómo haces pruebas, cómo publicas, qué revisas en una revisión de código, cómo escribes) y las convierte en reglas que tú apruebas. Escribe esas reglas en `CLAUDE.md`, `AGENTS.md` y en las skills de los agentes, para que los agentes que ya usas trabajen como tú.

Cada regla muestra las palabras exactas de las que salió. Nada se convierte en regla hasta que la aceptas. JustLikeMe nunca actúa en tu nombre: lee, sugiere y escribe el Markdown que tú apruebas.

> **En resumen:** les dices a tus agentes de programación las mismas cosas una y otra vez. JustLikeMe se da cuenta, redacta esos hábitos como reglas y, una vez que las apruebas, las escribe donde las leerá cada agente que uses. Se ejecuta en tu máquina, a través de la CLI de agente con la que ya tienes la sesión iniciada.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="La bandeja de entrada de JustLikeMe: reglas sugeridas agrupadas por manual, como 'Never push to main directly' marcada como línea roja, con la cita del desarrollador de la sugerencia seleccionada y los botones Aceptar, Editar y Rechazar." src=".github/assets/inbox-light.png" width="800">
</picture>
<br><sub>Datos de ejemplo inventados: <code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> inicia la app con ellos.</sub>
</p>


## Inicio rápido

```
npm install -g justlikeme   # o descarga la app de escritorio desde Releases (ver Instalación)
jlm doctor                  # comprueba tus agentes y gh, y te dice qué instalar o dónde iniciar sesión
jlm ui                      # abre la app: la configuración inicial y luego la primera ejecución de aprendizaje
```

Revisa las sugerencias en la bandeja de entrada y luego pulsa Aplicar (o usa `jlm apply --dry-run` para ver antes el diff, `jlm apply` para escribirlo y `jlm undo <id>` para revertirlo).

## Privacidad

- **Qué lee:** tus sesiones de Claude Code (`~/.claude/projects`, donde también guardan las suyas la pestaña Code de la app de escritorio de Claude y la extensión de VS Code), tus sesiones de Cowork en la app de escritorio de Claude (`~/Library/Application Support/Claude/local-agent-mode-sessions`), tus sesiones de Codex desde la CLI y la extensión para IDE (`~/.codex/sessions` y `archived_sessions`), tus sesiones de Gemini CLI (`~/.gemini/tmp`), las transcripciones de agente de Cursor (`~/.cursor/projects/*/agent-transcripts`; Cursor no documenta este formato, así que su lectura es de mejor esfuerzo), tus sesiones de GitHub Copilot (Copilot CLI y el agente Copilot de VS Code en `~/.copilot/session-state`, el chat integrado en el editor de VS Code en su `workspaceStorage/*/chatSessions`), tus sesiones de OpenCode (`~/.local/share/opencode/opencode.db`, solo lectura), tus sesiones de Kilo Code desde su CLI y sus extensiones para VS Code y JetBrains (`~/.local/share/kilo/kilo.db`, solo lectura), tus sesiones de Cline desde su extensión para VS Code, su CLI y su plugin para JetBrains (`~/.cline/data/sessions`, y las tareas de antes de Cline 4 en `globalStorage/saoudrizwan.claude-dev/tasks` de VS Code), tus conversaciones de Antigravity (las transcripciones de la CLI `agy` y de la app de escritorio en `~/.gemini/antigravity-cli/brain` y `~/.gemini/antigravity/brain`; Antigravity no documenta este formato, así que su lectura es de mejor esfuerzo) y los comentarios de revisión de pull requests que escribiste en GitHub (a través de tu propio inicio de sesión en `gh`). En cada proyecto en el que se ejecutó una sesión, lee `.git` (para conocer el repositorio), los nombres de archivo y los manifiestos de compilación como `package.json` (para saber con qué está hecho); nunca tu código fuente ni tu historial de commits. De las sesiones de los agentes también anota las **rutas** de los archivos que el agente editó alrededor de cada uno de tus mensajes (nunca su contenido), para que una regla sobre una parte del código pueda limitarse a ella.
- **Qué envía y adónde:** fragmentos breves y depurados de tus propios mensajes, enviados a través de **tu propia** línea de comandos `claude`, `codex` o `gemini`, igual que funcionan tus sesiones normales. Las claves de API, los tokens, las claves privadas, los correos electrónicos y los números de teléfono se eliminan antes, y de nuevo de todo lo que devuelve el modelo.
- **Dónde guarda las cosas:** todo se queda en `~/.justlikeme` (`%APPDATA%\JustLikeMe` en Windows), legible solo por ti. No hay ningún servidor de JustLikeMe ni telemetría.
- **Otras conexiones de red:** `gh` llama a la API de GitHub (solo cuando está activado aprender de los comentarios de revisión), y la app de escritorio comprueba en GitHub Releases si hay una versión más reciente al iniciarse. Las actualizaciones se descargan y se verifican, pero solo se instalan cuando eliges *Reiniciar para instalar*. *Buscar actualizaciones* en Ajustes → Acerca de pregunta a npm cuál es la versión más reciente, solo cuando haces clic. Consulta [PRIVACY.md](PRIVACY.md) para ver la lista completa.
- **Lo que nunca hace:** publicar en ningún sitio, cambiar tu código, hacer commit, push o merge. Aprender a través de Claude Code o Gemini CLI se ejecuta sin ninguna herramienta: entra texto, sale texto. Codex no permite desactivar sus herramientas, así que se ejecuta en un sandbox de solo lectura: puede leer archivos, pero no escribirlos ni usar la red.

## Instalación

Necesitas **Claude Code**, **Codex** o **Gemini CLI** instalado y con la sesión iniciada: el aprendizaje se ejecuta con el que elijas en Ajustes → Aprendizaje (el primer inicio escoge el primero que funcione). Las sesiones de Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline y Antigravity se leen y también reciben tus reglas, pero no pueden ejecutar el aprendizaje. La GitHub CLI (`gh`) es opcional, para aprender de tus comentarios de revisión.

| Plataforma | Descarga | Notas |
|---|---|---|
| macOS (Apple Silicon / Intel) | `.dmg` desde [Releases](https://github.com/zestworks-io/justlikeme/releases) | Aún no está firmada por Apple: la primera vez elige **Abrir igualmente** (abajo) |
| Windows 10+ | `.msi` o `.exe` desde Releases | Las primeras versiones no están firmadas: en el aviso de SmartScreen elige **Más información → Ejecutar de todas formas** |
| Linux | `.AppImage`, `.deb` o `.rpm` desde Releases | |
| Línea de comandos (cualquier SO) | `npm install -g justlikeme` | Requiere Node.js 22.13 o posterior |

**Abrir la app de macOS por primera vez.** Aún no está firmada por Apple, así que macOS dice que *no pudo verificar* JustLikeMe. Haz clic en **OK**, abre Ajustes del Sistema → Privacidad y seguridad, baja hasta el aviso de que JustLikeMe se bloqueó, elige **Abrir igualmente** y confirma. Solo lo haces una vez (o ejecuta `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app` en Terminal). Por la falta de firma, macOS también puede volver a pedir acceso a tus carpetas Escritorio, Documentos u otras después de una actualización; si una carpeta sigue bloqueada con su interruptor activado, desactívalo y vuelve a activarlo en Privacidad y seguridad → Archivos y carpetas.

La app busca `claude`, `codex`, `gemini` y `gh` en el primer inicio y muestra el comando para instalar o iniciar sesión en lo que falte.

JustLikeMe inicia Claude Code con `--setting-sources ""`, así que ninguno de tus archivos de ajustes de Claude Code (hooks, permisos) se carga en sus ejecuciones. Eso también significa que el inicio de sesión configurado solo en los ajustes (un `apiKeyHelper`, o Amazon Bedrock / Google Vertex AI mediante `env` en `~/.claude/settings.json`) no lo usan las ejecuciones de JustLikeMe: inicia sesión con `claude auth login` o define esas variables de entorno donde se inicia JustLikeMe. `jlm doctor` te avisa cuando tus ajustes usan alguna de estas opciones.

Gemini CLI no tiene forma de omitir sus ajustes ni de no guardar un chat, así que aprender a través de él funciona de otra manera: cada llamada se ejecuta en una carpeta propia de JustLikeMe (`~/.justlikeme/gemini/runs`) con una política de nivel Admin que oculta todas las herramientas, incluidas las de MCP, y sin extensiones ni servidores MCP; el chat que Gemini CLI guarda para esa llamada se elimina después, y JustLikeMe nunca lo vuelve a leer como si fueran tus palabras. Tus hooks de Gemini CLI siguen ejecutándose, y tu `~/.gemini/GEMINI.md` forma parte de lo que lee. Gemini CLI cuenta como con la sesión iniciada cuando sus ajustes indican un método de autenticación (su primera ejecución interactiva lo hace) o cuando está definida `GEMINI_API_KEY` (u otra de sus variables de autenticación).

## Cómo funciona

1. **Leer**: las sesiones nuevas de Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline y Antigravity se leen cada 10 minutos. Solo cuentan los mensajes que escribiste tú; las respuestas de los agentes se usan únicamente para entender qué estabas corrigiendo. Un proyecto (todo su repositorio, con sus comentarios de revisión de GitHub) o una sola sesión se pueden excluir en la página Sesiones: lo que se dijo ahí se olvida y no se escriben reglas en un proyecto excluido.
2. **Destilar**: cada 4 horas de forma predeterminada (Ajustes → Aprendizaje → *Aprender cada*: 1, 2, 4, 6 o 12 horas, o una vez al día; *Ejecutar ahora* en cualquier momento), tus palabras se agrupan y se convierten en reglas candidatas para tus manuales. Todo el mundo empieza con los mismos manuales integrados, en el orden de la jornada de un desarrollador: diseño y UX, funciones de IA, pruebas (móvil, web, backend), redacción y documentación, lanzamiento, revisión y auditoría, y forma de trabajar. El conjunto crece para adaptarse a tu forma de trabajar. Pruebas — Móvil reúne iOS y Android; una regla para una sola plataforma se limita a ella, así que solo se escribe en tus proyectos de iOS (o de Android). Justo después de la primera ejecución de aprendizaje, la configuración inicial muestra «Tus manuales»: los manuales sugeridos a partir de todo lo que dijiste, más los demás integrados (todos menos Forma de trabajar, que siempre se conserva) marcados cuando se encontró algo para ellos o tus proyectos apuntan a ellos; conserva, renombra o desmarca antes de revisar. Después, cuando varias reglas comparten un tema que ningún manual cubre (acumulándose en Forma de trabajar o dentro de un manual que se ha vuelto demasiado amplio), el aprendizaje sugiere un manual nuevo en la bandeja de entrada: créalo (con otro nombre si quieres) y esas reglas pasan a él, o di que no, gracias, y no se volverá a sugerir. Cada regla tiene un tipo (regla, procedimiento, entorno, línea roja), un ámbito (en todas partes, una plataforma o un proyecto), opcionalmente los archivos a los que se refiere («Solo al trabajar en» `packages/ui/**` o `**/*.test.ts`, sugeridos a partir de los archivos que tu agente estaba editando cuando lo dijiste) y las citas que la respaldan.
3. **Revisar**: acepta, edita, cambia el ámbito o rechaza cada candidata en la bandeja de entrada. Solo se sugieren tus propios estándares de trabajo: las decisiones de producto (lo que ofrece una app, sus precios, sus pantallas) se dejan fuera. Las sugerencias que se solapan se combinan en una sola regla breve, así que nunca revisas lo mismo dos veces. Algo que dijiste tres veces o menos espera hasta que lo digas una cuarta vez (salvo las líneas rojas; en Ajustes → Aprendizaje puedes cambiar cuántas veces hacen falta). La bandeja de entrada es una lista por grupos junto al elemento seleccionado, como una bandeja de correo: manuales sugeridos, contradicciones con una regla que aceptaste (reemplazas esa regla o conservas ambas, nunca por accidente), reglas que tus agentes no siguen, reglas nuevas agrupadas por manual y, plegadas, las que ya cubre una regla aceptada, las reglas que pueden estar obsoletas y las que esperan más menciones. Una sugerencia que solo repite una regla aceptada (una que se aplica al menos igual de ampliamente) se incorpora sola a esa regla, como citas adicionales; las demás que cubre las fusionas tú una a una o todas a la vez. Si hay más de 10 decisiones pendientes, llegan de 10 en 10, primero las más importantes (las contradicciones y luego el resto), y el indicador de la barra lateral cuenta lo que queda del lote; *Mostrar todas* las muestra todas. Selecciona una fila para verla completa; decide sobre una regla nueva desde su fila (al pasar el puntero, o con A / R; J / K para moverte, X para marcar; en un manual sugerido, A lo crea y R lo descarta), o marca varias y acéptalas o recházalas juntas. En una ventana estrecha, la lista y el elemento se turnan. Cada tarjeta muestra lo más directo que dijiste. Las reglas rechazadas nunca se vuelven a proponer; tus ediciones también le enseñan. ¿Prefieres no revisar este lote? El botón *Decide por mí* de la bandeja de entrada lo decide una vez (o para siempre). ¿Prefieres no revisar nunca? Pon Ajustes → Aprendizaje → Revisar sugerencias en *Decide por mí* (o elígelo durante la configuración inicial): tras cada ejecución de aprendizaje, JustLikeMe acepta lo que aprendió, fusiona las repeticiones con tus reglas, crea los manuales sugeridos, adopta una redacción más firme para las reglas que no se siguen y lo aplica. Las contradicciones y las reglas obsoletas te siguen esperando, igual que cualquier sugerencia con un enlace, un comando, un ajuste (una variable de entorno o una opción), una ruta de credenciales o palabras que no son de tus propios mensajes (pueden venir de una respuesta del agente o de algo pegado), para que ningún texto que no escribiste llegue a tus agentes sin que lo leas. Cada pasada aparece en Actividad como *Decidido por ti*, y cualquier regla se puede eliminar y cualquier aplicación, deshacer.
4. **Aplicar**: las reglas aceptadas van a una sección claramente marcada de `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` y `~/.gemini/GEMINI.md`, y cada manual se convierte en una skill para cada uno de ellos (las de Codex en `~/.agents/skills`, donde Codex busca ahora; los enlaces que una versión anterior dejó en `~/.codex/skills` se quitan). Las reglas de proyecto van a `CLAUDE.local.md`; Codex y Gemini CLI, que no tienen un archivo de proyecto sin commit, las reciben como secciones de proyecto de su propio archivo; Cursor, que lee `~/.claude/CLAUDE.md` y `~/.claude/skills` por sí mismo, recibe un `.cursor/rules/justlikeme.mdc` siempre aplicado por proyecto. GitHub Copilot recibe `~/.copilot/copilot-instructions.md` (lo lee Copilot CLI; el agente integrado en el editor de VS Code lee `~/.claude/CLAUDE.md` en su lugar, cuando `chat.useClaudeMdFile` está activado). OpenCode lee `~/.claude/CLAUDE.md` mientras no tenga un `~/.config/opencode/AGENTS.md` propio; JustLikeMe lo deja así a menos que elijas *Darle a OpenCode su propio archivo*, que copia lo que escribiste en CLAUDE.md. Kilo Code hace lo mismo con `~/.config/kilo/AGENTS.md`; JustLikeMe nunca crea ese archivo y solo escribe en él cuando ya lo tienes. Cline recibe un archivo propio, `~/.cline/rules/justlikeme.md`. Antigravity lee `~/.gemini/GEMINI.md`, así que ese bloque se sigue escribiendo mientras Antigravity esté activado, incluso con el interruptor de Gemini CLI desactivado (las skills de Gemini CLI no se enlazan para él). Copilot, OpenCode, Kilo Code y Cursor leen las skills de Claude Code, así que no reciben una copia propia. Una regla limitada a ciertos archivos se escribe en el formato propio de cada agente: `.claude/rules/jlm-*.md` de Claude Code (`paths:`), un `.cursor/rules/justlikeme-*.mdc` de Cursor (`globs:`), un `.instructions.md` de Copilot (`applyTo:`); los agentes sin formato propio la reciben bajo un encabezado «When working on …:». `CLAUDE.local.md` y todos nuestros archivos de proyecto se mantienen fuera de git mediante el propio `.git/info/exclude` del repositorio, nunca su `.gitignore` versionado. (En la página Agentes, Claude Code y Codex comparten un interruptor, *Escribir también el CLAUDE.md de cada proyecto* / *AGENTS.md*, que escribe también las reglas de proyecto en esos dos archivos; git suele versionarlos). Solo se escribe para los agentes instalados en tu equipo. La página Agentes (en la barra lateral) muestra todos los agentes junto al que seleccionas (primero los instalados, con un punto que indica cuáles te necesitan): de qué aprende, los archivos exactos de los que lee tus reglas (con vista previa), los cambios de reglas pendientes de llegarle (revisa el diff y aplícalos solo para ese agente), cualquier problema con una solución de un clic, y dos interruptores: aprender de sus sesiones y darle tus reglas (al desactivarlo, las reglas se quitan la próxima vez que apliques). Aplicar tiene su propia página, **Aplicar** en la barra lateral, cuyo contador indica las reglas que esperan entrar o salir (cada una aparece como *Sin aplicar* en Manuales); la bandeja de entrada muestra un aviso con *Revisar y aplicar* (el primer botón al terminar un lote o cuando todo está decidido) que la abre. La página lista las reglas que salen y a qué agentes va cada una (nuevas, cambiadas desde que llegaron a tus agentes, o solo a un lugar nuevo), y cada una se puede editar, retener (se queda en su manual pero no se envía hasta que la envíes de nuevo) o eliminar antes de salir; las líneas que se quitan y de qué agentes; y los agentes para los que se escribe, que se pueden detener ahí. Primero ves el diff, cada aplicación anterior muestra las reglas que añadió y quitó, y cualquier aplicación se puede deshacer. Un archivo que editas entre la vista previa y la aplicación conserva tu edición: nuestra sección se inserta en él tal como esté en ese momento, y un archivo completamente nuestro que hayas modificado se omite. Los archivos se reemplazan en un solo paso (un `~/.claude/CLAUDE.md` que sea un enlace simbólico sigue siéndolo), y solo se ejecuta una aplicación a la vez, ya sea desde la app o desde `jlm`.
5. **¿Funciona?**: una vez que una regla ha llegado a tus agentes, volver a decirla significa que el agente no la sigue. Una regla que volviste a decir en dos o más sesiones de agente iniciadas después de aplicarla (en proyectos donde se aplica) aparece en la bandeja de entrada como *No se sigue*, con las citas y la redacción más firme que sugiere el modelo (se pide una vez por redacción, durante el aprendizaje). Usa esa redacción, conviértela en línea roja, edítala o sigue observando. Reformular una regla, cambiar su tipo o deshacer la aplicación reinicia el recuento.
6. **Limpieza**: una regla limitada a proyectos o a una plataforma en los que no has trabajado en 90 días (o cuya carpeta de proyecto ya no existe), y que nadie ha dicho en ese tiempo, aparece como *Posiblemente obsoleta*: quítala o consérvala otros 90 días. Una regla para todas partes solo se propone tras 120 días sin que nadie la diga (contados desde que la aceptaste), como comprobación y no como eliminación: una regla que tu agente sigue rara vez se repite.

Ajustes → Aprendizaje también incluye un presupuesto mensual de aprendizaje, el modelo que se usa para leer el historial, cuánto tiempo se quedan en la bandeja de entrada las sugerencias sin decidir (30 días de forma predeterminada) y cuánto tiempo se conserva la actividad (90 días de forma predeterminada; la de este mes se conserva siempre).

Los manuales son Markdown normal en `~/.justlikeme/playbooks/`. Edítalos a mano si quieres; siguen funcionando sin JustLikeMe. En la página Manuales, Nuevo manual añade uno tuyo, y Editar manual permite renombrarlo, indicar qué va en él (el aprendizaje clasifica las sugerencias según esto) y cuándo deben usarlo los agentes (la línea por la que se encuentra su skill). Cada sección (líneas rojas, reglas, procedimientos, entornos) tiene Editar todo: sus reglas como filas de texto y ámbito, que puedes añadir, quitar o (en los procedimientos) reordenar, y el historial de cada regla conservada se mantiene por ti (una regla quitada cuenta como eliminada: no se vuelve a sugerir); Editar todo el archivo como texto está ahí para notas y secciones propias. Cualquier manual se puede eliminar, y sus reglas pasan al manual que elijas, excepto Forma de trabajar: recoge lo que no encaja en ningún otro sitio, y se puede renombrar. Los manuales de versiones anteriores que se fusionaron (Pruebas — iOS y Android en Pruebas — Móvil, Docs en Redacción y documentación) se trasladan en el primer inicio, y sus archivos se conservan junto a los demás como `*.md.merged-*`; la siguiente aplicación reemplaza sus skills.

## Línea de comandos

```
jlm ui                 Abre la app en tu navegador (inicia el servicio en segundo plano si hace falta)
jlm daemon             Ejecuta el servicio en segundo plano, pero en primer plano
jlm status             Qué se ha aprendido y si el servicio en segundo plano está en ejecución
jlm doctor             Comprueba tus agentes (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity) y la GitHub CLI
jlm learn              Lee las sesiones nuevas y aprende de ellas ahora (usa tu agente, como Ejecutar ahora en la app)
jlm apply --dry-run    Muestra lo que se escribiría para tus agentes
jlm apply              Lo escribe (imprime un id para `jlm undo <id>`)
jlm undo <id>          Revierte una aplicación
jlm upgrade            Actualiza jlm y su interfaz web, y la app de escritorio si está abierta (--check solo lo comprueba)
jlm uninstall          Quita todo lo que escribió JustLikeMe, evita que se abra al iniciar sesión, elimina ~/.justlikeme
jlm uninstall --keep-data   Lo mismo, pero conserva ~/.justlikeme (reglas, manuales, historial)
```

Todos los comandos salvo `daemon` aceptan `--json` para obtener una salida legible por máquinas, y todos aceptan `-h` / `--help`. `jlm undo` sin id muestra las aplicaciones recientes, y `jlm uninstall` pide confirmación en una terminal (`--yes` la omite y es obligatorio en scripts).

Mientras la app o `jlm daemon` están en ejecución, `jlm apply` y `jlm undo` pasan por ellos. `jlm uninstall` requiere cerrarlos antes. Quita todos los bloques, archivos de reglas, archivos de proyecto, enlaces de skills y líneas de exclusión de git que registró una aplicación (y cualquier cosa nuestra que escribirían las reglas actuales), pero solo donde nuestro marcador sigue presente: un archivo que desde entonces has hecho tuyo se indica como dejado atrás, sin tocarlo. En macOS y Linux quita el elemento de inicio de sesión de la app; en Windows te indica dónde desactivarlo. Después muestra lo que quitó y lo que dejó, y la app en sí la mueves tú a la Papelera.

## Añadir un agente

Cada agente es una entrada en `packages/core/src/agents/descriptors.ts`: su carpeta personal, su archivo de reglas global, adónde van sus reglas de proyecto, si tiene skills propias o lee las de Claude Code, cómo recibe las reglas limitadas por ruta y su lector de sesiones. Los lectores de sesiones están en `packages/core/src/sources/`: implementa la interfaz `Source` (`home()`, `files(home)`, `parse(file)` y `stat(file)` cuando sus sesiones no son un archivo cada una), devolviendo solo los mensajes que escribió el usuario con `isOriginal: true` (y, en ellos, los archivos que editó el agente, mediante `sources/edits.ts`), y añade una prueba basada en fixtures junto a las existentes en `packages/core/test/`.

## Desarrollo

```
pnpm install
pnpm -r test                                   # todas las pruebas
pnpm --filter @justlikeme/ui dev               # UI con recarga en caliente
pnpm --filter @justlikeme/desktop tauri dev    # app de escritorio (requiere Rust)
node apps/desktop/scripts/smoke.mjs            # prueba de humo de la app de escritorio
```

Consulta [CONTRIBUTING.md](CONTRIBUTING.md) para el flujo de trabajo y [ARCHITECTURE.md](ARCHITECTURE.md) para ver cómo encajan las piezas. Informes de seguridad: [SECURITY.md](SECURITY.md).

## Licencia

MIT © Zestworks. La app está disponible en English, 简体中文, 繁體中文, 日本語, 한국어 y Español (Ajustes → General → Idioma); las reglas se quedan en el idioma en que las escribiste.

JustLikeMe es un proyecto independiente, sin relación con Anthropic, OpenAI, Google, GitHub, Anysphere (Cursor), el proyecto OpenCode, Kilo Code ni Cline, ni respaldado por ellos. Claude Code, Codex, Gemini CLI, GitHub Copilot, Cursor, OpenCode, Kilo Code, Cline y Antigravity son marcas de sus respectivos titulares; se nombran aquí solo para indicar con qué herramientas funciona JustLikeMe.

Las compilaciones incluyen software de terceros bajo sus propias licencias. `scripts/notices.mjs` escribe sus avisos en cada compilación, como `THIRD_PARTY_NOTICES.txt`: la app y `jlm ui` lo muestran en Ajustes → General → Licencias de código abierto.
