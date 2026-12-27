# OMP Desktop

[Русский](#русский) · [English](#english)

Найдите и прочитайте сохранённый ответ без запроса к модели. Продолжить сессию можно в терминале Oh My Pi.  
Find and read a saved answer without sending a model request. Resume a session in an Oh My Pi terminal tab.

Windows / Linux (x86-64) · [Установите Oh My Pi отдельно / Install Oh My Pi separately](https://github.com/can1357/oh-my-pi#install)  
Доступ к модели не включён. / Model access isn't included.

**[Скачать стабильный выпуск / Download the latest stable release](https://github.com/Omnividente/omp-desktop/releases/latest)** · [Установка](#установка) / [Install](#installation)  
[Смотреть демо (16 с) / Watch the demo (16 s)](docs/media/README.md)

[![Saved answer for “keyboard” in a history panel over an open terminal tab](docs/media/omp-desktop-history.png)](docs/media/README.md)

*Пример с подготовленной историей. / Sample session history.*

## Русский

**OMP Desktop** — независимый графический клиент для Oh My Pi. В терминале вы работаете с агентом, а в Desktop выбираете проект, ищете прошлые ответы и управляете вкладками. Установите OMP отдельно. Модель, подписка провайдера и API-ключи в Desktop не входят.

### Что можно делать

- **Найти и прочитать ответ.** Поиск по сообщениям охватывает недавние сессии проекта. В показанной версии 0.11.5 он проверяет до 20 последних сессий, а в длинных историях только начало и конец. Откройте результат без запуска нового терминала и без запроса к модели.
- **Продолжить работу в терминале.** Возобновляйте сессии в отдельных вкладках, находите открытые терминалы и переключайтесь между ними. Готовый ответ можно развернуть над работающим терминалом.
- **Вернуться к проекту.** Откройте недавнюю сессию или проследите, в каких сессиях продолжалась работа после передачи контекста (handoff).
- **Перенести историю.** Импортируйте JSONL из OMP или Codex либо скопируйте сохранённую сессию в другой проект.
- **Настроить OMP.** Выберите модели, роли и провайдеров. Посмотрите доступные определения агентов и сведения о лимитах, которые передаёт установленный OMP.
- **Управлять расширениями.** В разделе «Настройки → Расширения» можно установить навыки, плагины и серверы MCP, проверить подключение и выбрать, какие обновления Desktop будет искать в фоне.
- **Настроить интерфейс.** Выберите русский, английский или упрощённый китайский язык, тёмную, светлую или системную тему. Размеры текста интерфейса и терминала можно менять отдельно.
- **Разобраться с проблемой.** Проверьте память, свободное место на диске и процессы OMP. Подробности о сбоях доступны в центре сбоев.

Кнопка **«Читать»** открывает сохранённый диалог с форматированием Markdown, таблицами и кодом. Внутри диалога можно искать по загруженному тексту и копировать ответы. [Больше о возможностях и ограничениях](docs/FEATURES.ru.md).

README описывает текущие исходники. Набор возможностей установленной версии сверяйте с [описанием её выпуска](https://github.com/Omnividente/omp-desktop/releases).

### Установка

1. [Установите и настройте Oh My Pi](https://github.com/can1357/oh-my-pi#install) для своего пользователя ОС. Проверьте, что команда `omp --version` работает в обычном терминале.
2. Откройте [последний стабильный выпуск OMP Desktop](https://github.com/Omnividente/omp-desktop/releases/latest).
3. Скачайте пакет для своей системы. Готовые сборки предназначены для **x86-64**.

| Система | Пакеты |
| --- | --- |
| Windows x64 | Установщик `.exe` (NSIS) или `.msi`. |
| Linux x86-64 | `.AppImage`, `.deb` или `.rpm`. |

AppImage:

```bash
chmod +x OMP.Desktop_*.AppImage
./OMP.Desktop_*.AppImage
```

Debian / Ubuntu:

```bash
sudo apt install ./OMP.Desktop_*_amd64.deb
```

Fedora / совместимые RPM-системы:

```bash
sudo dnf install ./OMP.Desktop-*.x86_64.rpm
```

В openSUSE используйте `sudo zypper install ./OMP.Desktop-*.x86_64.rpm`.

### Первые шаги

1. Откройте Desktop и выберите папку проекта через **«Открыть папку»**.
2. Если OMP не найден, откройте **«Настройки → Основное»**, укажите путь к установленному исполняемому файлу OMP и сохраните настройку.
3. Если у проекта уже есть история, нажмите **«Читать»**, чтобы открыть её без запроса к модели. Чтобы продолжить работу, возобновите сессию в терминале. Если истории ещё нет, выберите **«Новая сессия»**.
4. При необходимости выберите модели и провайдеров в настройках. Их доступность и возможности зависят от установленного OMP и подключённых учётных данных.

### Обновления

По умолчанию Desktop предлагает стабильные выпуски. Нажмите на номер версии приложения, чтобы проверить обновления вручную.

Для тестирования предварительных выпусков включите **«Настройки → Основное → Предлагать предварительные версии»** и сохраните настройку. Установка требует подтверждения; выключение этой опции не откатывает уже установленную версию. Все предварительные выпуски доступны в [списке релизов](https://github.com/Omnividente/omp-desktop/releases).

### Данные и провайдеры

- Проекты, настройки и история находятся на вашем компьютере. При работе OMP может отправлять запросы и контекст настроенным провайдерам; локальный интерфейс не означает офлайн-работу модели.
- Ключи, добавленные через Desktop, используют системное хранилище учётных данных. Если оно недоступно, приложение предупреждает о резервном локальном файле с ограниченными правами; этот файл не зашифрован.
- Просмотр и импорт истории не удаляют секреты из исходного JSONL. Перед публикацией логов, сессий или снимков проверяйте их содержимое.
- Доступ по API и потребительская подписка могут иметь разные условия и оплату. Проверяйте правила выбранного провайдера перед подключением.

[Подробнее о приватности и условиях доступа](docs/PRIVACY.md#русский).

### Помощь и участие

[Сообщить об ошибке или предложить улучшение](https://github.com/Omnividente/omp-desktop/issues) · [Задать вопрос](https://github.com/Omnividente/omp-desktop/discussions) · [Внести вклад](CONTRIBUTING.md)

В сообщении об ошибке укажите версии Desktop и OMP, ОС и шаги воспроизведения. Об уязвимостях сообщайте [приватно](SECURITY.md).

OMP Desktop — самостоятельный проект с открытым исходным кодом, который не входит в официальную поставку Oh My Pi. Вопросы об интерфейсе Desktop обсуждаются в этом репозитории; [обсуждение интеграции с OMP](https://github.com/can1357/oh-my-pi/issues/12456) не означает одобрения проекта upstream.

## English

**OMP Desktop** is an independent graphical client for Oh My Pi. Work with the agent in an OMP terminal and use Desktop to switch projects, find past answers, and manage tabs. Install OMP separately. Desktop does not include a model, provider subscription, or API keys.

### What you can do

- **Find and read a saved answer.** Search messages in recent project sessions. Version 0.11.5, shown in the demo, searches up to 20 recent sessions and checks only the beginning and end of long histories. Open a match without starting another terminal or sending a model request.
- **Resume work in a terminal.** Run sessions in separate terminal tabs, find an open tab, and switch between them. Expand a completed answer above a running terminal.
- **Return to a project.** Reopen a recent session or see how work continued across sessions after a handoff.
- **Bring your history.** Import OMP or Codex JSONL files, or copy a saved session to another project.
- **Configure OMP.** Choose models, roles, and providers. Review agent definitions and the usage information available from your installed runtime.
- **Manage extensions.** In Settings → Extensions, install skills, plugins and MCP servers, test connections and choose which updates Desktop checks for in the background.
- **Adjust the interface.** Choose Russian, English, or Simplified Chinese and a dark, light, or system theme. Set separate text sizes for the interface and terminal.
- **Investigate problems.** Check memory, disk space, OMP processes, and reported runtime incidents.

Choose **Read** to see saved conversations with rendered Markdown, tables, and code. Inside a conversation, search the loaded text or copy an answer. [More about features and limits](docs/FEATURES.md).

This README describes the current source tree. Check an installed version against its [release notes](https://github.com/Omnividente/omp-desktop/releases).

### Installation

1. [Install and configure Oh My Pi](https://github.com/can1357/oh-my-pi#install) for your user account. Confirm that `omp --version` works in a regular terminal.
2. Open the [latest stable OMP Desktop release](https://github.com/Omnividente/omp-desktop/releases/latest).
3. Download a package for your system. Prebuilt packages target **x86-64**.

| System | Packages |
| --- | --- |
| Windows x64 | `.exe` installer (NSIS) or `.msi`. |
| Linux x86-64 | `.AppImage`, `.deb`, or `.rpm`. |

AppImage:

```bash
chmod +x OMP.Desktop_*.AppImage
./OMP.Desktop_*.AppImage
```

Debian / Ubuntu:

```bash
sudo apt install ./OMP.Desktop_*_amd64.deb
```

Fedora / compatible RPM systems:

```bash
sudo dnf install ./OMP.Desktop-*.x86_64.rpm
```

On openSUSE, use `sudo zypper install ./OMP.Desktop-*.x86_64.rpm`.

### First steps

1. Launch Desktop and select a project with **Open folder**.
2. If OMP is not detected, open **Settings → General**, set the path to your installed OMP executable, and save.
3. If you have a saved session, choose **Read** to view it without sending a model request, or resume it in a terminal to keep working. If the project has no history yet, choose **New session**.
4. Choose models and providers in Settings when needed. Availability and capabilities depend on the installed OMP runtime and configured credentials.

### Updates

Desktop offers stable releases by default. Click the application version to check manually.

To test prereleases, enable **Settings → General → Offer prerelease versions** and save. Installation requires confirmation; disabling this option does not downgrade an installed version. [Browse all releases, including prereleases](https://github.com/Omnividente/omp-desktop/releases).

### Data and providers

- Projects, preferences, and history are stored on your computer. OMP may send prompts and context to configured providers; a local interface does not mean offline inference.
- Keys added through Desktop use the OS credential store. If it is unavailable, Desktop warns and uses a local fallback file with restricted permissions; that file is not encrypted.
- Reading or importing history does not remove secrets from the original JSONL. Inspect logs, sessions, and screenshots before sharing them.
- API access and consumer subscriptions may have different terms and billing. Check the provider's rules before connecting.

[More about privacy and provider access](docs/PRIVACY.md#english).

### Help and contributions

[Report a bug or request a feature](https://github.com/Omnividente/omp-desktop/issues) · [Ask a question](https://github.com/Omnividente/omp-desktop/discussions) · [Contribute](CONTRIBUTING.md)

Include Desktop and OMP versions, your OS, and reproduction steps in bug reports. Report vulnerabilities [privately](SECURITY.md).

OMP Desktop is an independent open-source project, separate from the official Oh My Pi distribution. Desktop support belongs in this repository; the [upstream integration discussion](https://github.com/can1357/oh-my-pi/issues/12456) does not imply endorsement.

## Development

Built with **Tauri 2, Rust, React, TypeScript, and xterm.js**. Requirements: Node.js 22.22.2+ on the 22.x line, 24.15.0+ on the 24.x line, or Node.js 26+. Use Rust 1.95+ and install the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/). Install OMP to exercise live sessions.

```bash
npm ci
npm run tauri dev
```

The React interface lives in `src/`; the native backend, PTY lifecycle, session discovery, and local settings live in `src-tauri/`.

[Development setup and checks](CONTRIBUTING.md) · [Release preparation and acceptance](docs/RELEASES.md) · [Proposal register](docs/PROPOSALS.md) · [Integration decisions](https://github.com/Omnividente/omp-desktop/issues/177)

## License

OMP Desktop is licensed under the [MIT License](LICENSE).
