<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
Tus agentes, trabajando igual que tú.<br>Aprende los estándares que repites una y otra vez a tus agentes de programación y los escribe donde todos los agentes los leen.
</h3>

<p align="center">
  <a href="LICENSE"><img alt="Licencia: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="Versión" src="https://img.shields.io/badge/version-0.5.0-informational"></a>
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

**Privado por diseño:** no hay servidor de JustLikeMe ni telemetría. Para aprender, envía fragmentos breves de tus propios mensajes, sin secretos, al modelo de tu propio agente de línea de comandos, y a ningún otro sitio. [Qué lee y qué envía](#privacidad).

<p align="center">
  <img alt="JustLikeMe en 27 segundos: en tres proyectos, el desarrollador pide cuatro veces a sus agentes que ejecuten las pruebas; la bandeja de entrada sugiere una regla con esas cuatro citas; la acepta, revisa el diff y la aplica; CLAUDE.md, AGENTS.md, GEMINI.md y las instrucciones de Copilot reciben la misma línea." src=".github/assets/demo.gif" width="800">
<br><sub>Datos de ejemplo inventados: <code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> inicia la app con ellos.</sub>
</p>

## Inicio rápido

```
npm install -g justlikeme   # o descarga la app de escritorio desde Releases (ver Instalación)
jlm doctor                  # comprueba tus agentes y gh, y te dice qué instalar o dónde iniciar sesión
jlm ui                      # abre la app: la configuración inicial y luego la primera ejecución de aprendizaje
```

Revisa las sugerencias en la bandeja de entrada (o en la terminal: `jlm review`) y luego pulsa Aplicar (o usa `jlm apply --dry-run` para ver antes el diff, `jlm apply` para escribirlo y `jlm undo <id>` para revertirlo).

## Privacidad

- **Qué lee:** tus sesiones de Claude Code (`~/.claude/projects`, donde también guardan las suyas la pestaña Code de la app de escritorio de Claude y la extensión de VS Code), tus sesiones de Cowork en la app de escritorio de Claude (`~/Library/Application Support/Claude/local-agent-mode-sessions`), tus sesiones de Codex desde la CLI y la extensión para IDE (`~/.codex/sessions` y `archived_sessions`), tus sesiones de Gemini CLI (`~/.gemini/tmp`), las transcripciones de agente de Cursor (`~/.cursor/projects/*/agent-transcripts`; Cursor no documenta este formato, así que su lectura es de mejor esfuerzo), tus sesiones de GitHub Copilot (Copilot CLI y el agente Copilot de VS Code en `~/.copilot/session-state`, el chat integrado en el editor de VS Code en su `workspaceStorage/*/chatSessions`), tus sesiones de OpenCode (`~/.local/share/opencode/opencode.db`, solo lectura), tus sesiones de Kilo Code desde su CLI y sus extensiones para VS Code y JetBrains (`~/.local/share/kilo/kilo.db`, solo lectura), tus sesiones de Cline desde su extensión para VS Code, su CLI y su plugin para JetBrains (`~/.cline/data/sessions`, y las tareas de antes de Cline 4 en `globalStorage/saoudrizwan.claude-dev/tasks` de VS Code), tus conversaciones de Antigravity (las transcripciones de la CLI `agy` y de la app de escritorio en `~/.gemini/antigravity-cli/brain` y `~/.gemini/antigravity/brain`; Antigravity no documenta este formato, así que su lectura es de mejor esfuerzo) y los comentarios de revisión de pull requests que escribiste en GitHub (a través de tu propio inicio de sesión en `gh`). En cada proyecto en el que se ejecutó una sesión, lee `.git` (para conocer el repositorio), los nombres de archivo y los manifiestos de compilación como `package.json` (para saber con qué está hecho); nunca tu código fuente ni tu historial de commits. De las sesiones de los agentes también anota las **rutas** de los archivos que el agente editó alrededor de cada uno de tus mensajes (nunca su contenido), para que una regla sobre una parte del código pueda limitarse a ella.
- **Qué envía y adónde:** fragmentos breves y depurados de tus propios mensajes, enviados a través de **tu propia** línea de comandos `claude`, `codex` o `gemini`, igual que funcionan tus sesiones normales. Las claves de API, los tokens, las claves privadas, los correos electrónicos y los números de teléfono se eliminan antes, y de nuevo de todo lo que devuelve el modelo.
- **Dónde guarda las cosas:** todo se queda en `~/.justlikeme` (`%APPDATA%\JustLikeMe` en Windows), legible solo por ti. No hay ningún servidor de JustLikeMe ni telemetría.
- **Otras conexiones de red:** `gh` llama a la API de GitHub (solo cuando está activado aprender de los comentarios de revisión), y la app de escritorio comprueba en GitHub Releases si hay una versión más reciente al iniciarse y una vez al día (se puede desactivar). Las actualizaciones se descargan y se verifican, pero solo se instalan cuando eliges *Reiniciar para instalar*. *Buscar actualizaciones* en Ajustes → Acerca de pregunta a npm cuál es la versión más reciente, solo cuando haces clic. Consulta [PRIVACY.md](PRIVACY.md) para ver la lista completa.
- **Lo que nunca hace:** publicar en ningún sitio, cambiar tu código, hacer commit, push o merge. Aprender a través de Claude Code o Gemini CLI se ejecuta sin ninguna herramienta: entra texto, sale texto. Codex no permite desactivar sus herramientas, así que se ejecuta en un sandbox de solo lectura: puede leer archivos, pero no escribirlos ni usar la red.

## Instalación

Necesitas **Claude Code**, **Codex** o **Gemini CLI** instalado y con la sesión iniciada: el aprendizaje se ejecuta con el que elijas en Ajustes → Aprendizaje (el primer inicio escoge el primero que funcione). Las sesiones de Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline y Antigravity se leen y también reciben tus reglas, pero no pueden ejecutar el aprendizaje. La GitHub CLI (`gh`) es opcional, para aprender de tus comentarios de revisión.

| Plataforma | Descarga | Notas |
|---|---|---|
| Línea de comandos (cualquier SO) | `npm install -g justlikeme` | Requiere Node.js 22.13 o posterior |
| macOS (Apple Silicon / Intel) | `.dmg` desde [Releases](https://github.com/zestworks-io/justlikeme/releases) | Aún no está firmada por Apple: la primera vez elige **Abrir igualmente** (abajo) |
| Windows 10+ | `.msi` o `.exe` desde Releases | Las primeras versiones no están firmadas: en el aviso de SmartScreen elige **Más información → Ejecutar de todas formas** |
| Linux | `.AppImage`, `.deb` o `.rpm` desde Releases | |

**Abrir la app de macOS por primera vez.** Aún no está firmada por Apple, así que macOS dice que *no pudo verificar* JustLikeMe. Haz clic en **OK**, abre Ajustes del Sistema → Privacidad y seguridad, baja hasta el aviso de que JustLikeMe se bloqueó, elige **Abrir igualmente** y confirma. Solo lo haces una vez (o ejecuta `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app` en Terminal). Por la falta de firma, macOS también puede volver a pedir acceso a tus carpetas Escritorio, Documentos u otras después de una actualización; si una carpeta sigue bloqueada con su interruptor activado, desactívalo y vuelve a activarlo en Privacidad y seguridad → Archivos y carpetas.

La app busca `claude`, `codex`, `gemini` y `gh` en el primer inicio y muestra el comando para instalar o iniciar sesión en lo que falte.

JustLikeMe inicia Claude Code con `--setting-sources ""`, así que ninguno de tus archivos de ajustes de Claude Code (hooks, permisos) se carga en sus ejecuciones. Eso también significa que el inicio de sesión configurado solo en los ajustes (un `apiKeyHelper`, o Amazon Bedrock / Google Vertex AI mediante `env` en `~/.claude/settings.json`) no lo usan las ejecuciones de JustLikeMe: inicia sesión con `claude auth login` o define esas variables de entorno donde se inicia JustLikeMe. `jlm doctor` te avisa cuando tus ajustes usan alguna de estas opciones.

Gemini CLI no tiene forma de omitir sus ajustes ni de no guardar un chat, así que aprender a través de él funciona de otra manera: cada llamada se ejecuta en una carpeta propia de JustLikeMe (`~/.justlikeme/gemini/runs`) con una política de nivel Admin que oculta todas las herramientas, incluidas las de MCP, y sin extensiones ni servidores MCP; el chat que Gemini CLI guarda para esa llamada se elimina después, y JustLikeMe nunca lo vuelve a leer como si fueran tus palabras. Tus hooks de Gemini CLI siguen ejecutándose, y tu `~/.gemini/GEMINI.md` forma parte de lo que lee. Gemini CLI cuenta como con la sesión iniciada cuando sus ajustes indican un método de autenticación (su primera ejecución interactiva lo hace) o cuando está definida `GEMINI_API_KEY` (u otra de sus variables de autenticación).

## Cómo funciona

1. **Leer:** cada 10 minutos lee los mensajes que escribiste en las sesiones de tus agentes (y, si quieres, tus comentarios de revisión en GitHub).
2. **Destilar:** cada 4 horas, lo que repites se convierte en reglas sugeridas, cada una con tus citas. Por defecto, una regla se sugiere cuando la has dicho 4 veces; las líneas rojas (lo que un agente nunca debe hacer), de inmediato.
3. **Revisar:** acepta, edita o rechaza cada una en la bandeja de entrada. Las rechazadas no se vuelven a sugerir.
4. **Aplicar:** mira el diff y escribe las reglas en una sección marcada del archivo propio de cada agente, y en skills. Tu texto nunca se modifica y cada aplicación se puede deshacer.
5. **Comprobar:** si repites una regla ya aplicada en dos o más sesiones, se marca como no cumplida y se propone una redacción más firme.

Una regla puede valer para todos los proyectos, una plataforma, un proyecto o ciertos archivos. [Cómo funciona, en detalle (en inglés)](docs/how-it-works.md) explica cada paso y los archivos exactos que recibe cada agente; la [guía de usuario (en inglés)](docs/user-guide.md) recorre la app.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="La bandeja de entrada de JustLikeMe: reglas sugeridas agrupadas por manual, como 'Never push to main directly' marcada como línea roja, con la cita del desarrollador de la sugerencia seleccionada y los botones Aceptar, Editar y Rechazar." src=".github/assets/inbox-light.png" width="800">
</picture>
</p>

## Comparación con otras herramientas

Otras herramientas abordan el mismo problema, y puede que alguna te convenga más:

| | Aprende de | Escribe en | Elígela si |
|---|---|---|---|
| **JustLikeMe** | Sesiones de nueve agentes y tus comentarios de revisión en GitHub | El archivo de reglas propio de cada agente, y skills | Usas más de un agente, quieres una app para revisar las reglas y saber cuáles no se cumplen |
| [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | Claude Code, mientras escribes o de sesiones pasadas | `CLAUDE.md`, `AGENTS.md`, archivos de skills | Trabajas sobre todo en Claude Code y quieres captar las correcciones dentro de la sesión |
| [context-autopilot](https://www.npmjs.com/package/context-autopilot) | Sesiones de Claude Code y Cursor | `CLAUDE.md`, `AGENTS.md` | Quieres una CLI pequeña o un servidor MCP que también muestre tus citas, o una comprobación en CI de archivos de contexto desactualizados |
| [claude-doctor](https://github.com/millionco/claude-doctor) | Sesiones de Claude Code | Muestra reglas para que las pegues | Quieres un diagnóstico rápido de tus sesiones |

<sub>Según la documentación de cada proyecto, diciembre de 2026. ¿Hay algo incorrecto o desactualizado? Abre un issue.</sub>

## Línea de comandos

```
jlm ui                 Abre la app en tu navegador (inicia el servicio en segundo plano si hace falta)
jlm daemon             Ejecuta el servicio en segundo plano, pero en primer plano
jlm status             Qué se ha aprendido y si el servicio en segundo plano está en ejecución
jlm doctor             Comprueba tus agentes (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity) y la GitHub CLI
jlm learn              Lee las sesiones nuevas y aprende de ellas ahora (usa tu agente, como Ejecutar ahora en la app)
jlm review             Revisa las sugerencias pendientes: aceptar, editar, ahora no o rechazar, una tecla cada una
jlm review list        Lístalas con sus ids (jlm review accept|skip|reject <id> decide una)
jlm rules              Tus reglas aceptadas: abre una para editarla, retenerla, enviarla, cambiar su alcance o borrarla (--here: solo las de esta carpeta)
jlm add "<regla>"      Añade una regla tuya, aceptada al instante (pregunta su playbook y su tipo si faltan)
jlm config             Tus ajustes: elige uno para cambiarlo (o config list, get <ajuste>, set <ajuste> <valor>)
jlm apply --dry-run    Muestra lo que se escribiría para tus agentes
jlm apply              Lo escribe (imprime un id para `jlm undo <id>`)
jlm undo <id>          Revierte una aplicación
jlm export [playbook]  Guarda los playbooks como archivos para compartirlos o llevarlos a otro equipo
jlm import <file>      Pone las reglas de un playbook exportado en tu bandeja de entrada, para aceptarlas o no
jlm upgrade            Actualiza jlm y su interfaz web, y la app de escritorio si está abierta (--check solo lo comprueba)
jlm uninstall          Quita todo lo que escribió JustLikeMe, evita que se abra al iniciar sesión, elimina ~/.justlikeme
jlm uninstall --keep-data   Lo mismo, pero conserva ~/.justlikeme (reglas, manuales, historial)
```

Todos los comandos salvo `daemon` aceptan `--json` para obtener una salida legible por máquinas, y todos aceptan `-h` / `--help`, que muestra las formas, opciones y teclas de ese comando. `jlm undo` sin id muestra las aplicaciones recientes, y `jlm uninstall` pide confirmación en una terminal (`--yes` la omite y es obligatorio en scripts).

La app hace lo mismo en la página Manuales: **Exportar…** en un manual, **Exportar todo…** en Todo, e **Importar manual**, que admite varios archivos a la vez.

Mientras la app o `jlm daemon` están en ejecución, todos los comandos `jlm` que cambian algo pasan por ellos. `jlm uninstall` requiere cerrarlos antes. Quita todos los bloques, archivos de reglas, archivos de proyecto, enlaces de skills y líneas de exclusión de git que registró una aplicación (y cualquier cosa nuestra que escribirían las reglas actuales), pero solo donde nuestro marcador sigue presente: un archivo que desde entonces has hecho tuyo se indica como dejado atrás, sin tocarlo. En macOS y Linux quita el elemento de inicio de sesión de la app; en Windows te indica dónde desactivarlo. Después muestra lo que quitó y lo que dejó, y la app en sí la mueves tú a la Papelera.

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
