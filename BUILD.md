# Сборка ProfInst из исходников (Windows 10/11 x64)

Целевая версия релиза — `1.0.0` (`x86_64-pc-windows-msvc`). Сборка полностью локальная для разработчика; готовый установщик ставит программу на целевой ПК **без интернета**.

## 1. Необходимое ПО на машине разработчика

1. **Visual Studio Build Tools (или Visual Studio Community/Professional) 2022 / 2026** с рабочей нагрузкой «Разработка классических приложений на C++» (Desktop development with C++):
   - компилятор MSVC `Hostx64/x64`;
   - **Windows 10 SDK** (например, 10.0.19041+ / 10.0.26100);
   - не запускайте `cargo` из обычного терминала, если в `PATH` стоит `link.exe` из Git (`C:\Program Files\Git\usr\bin\link.exe`). Используйте «x64 Native Tools Command Prompt for VS» или помощник проекта `scripts/msvc.ps1` (он находит VS через `vswhere.exe` и импортирует окружение `vcvars64.bat`).
2. **Rust stable (toolchain MSVC)**:
   - установить через `rustup-init.exe`, выбрать `stable-x86_64-pc-windows-msvc`;
   - проверить: `rustup default stable-x86_64-pc-windows-msvc`, `rustc --version`, `cargo --version`.
3. **Node.js 20+ (LTS) и npm** — только для `@tauri-apps/cli` и вспомогательных скриптов. Бандлер фронтенда не используется.
4. **WebView2 Runtime** на машине разработчика (обычно уже установлен вместе с Windows/Edge). Проверка: ключ реестра `HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`, значение `pv`.

## 2. Получение исходников и проверка тестов

```powershell
git clone <адрес репозитория> ProfInstr
cd ProfInstr
git checkout v1.0.0
npm install
```

Запуск автотестов Rust (используются временные файловые БД SQLite и `open_in_memory`, пользовательская база не затрагивается):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/msvc.ps1 cargo test --manifest-path src-tauri/Cargo.toml
# либо через npm:
npm test
```

Все 12 интеграционных тестов должны завершиться со статусом `ok`.

## 3. Запуск в режиме разработки

```powershell
# Вариант через npm-скрипт из окружения MSVC:
powershell -ExecutionPolicy Bypass -File scripts/msvc.ps1 npx.cmd tauri dev
# либо из «x64 Native Tools Command Prompt for VS»:
npm run dev
```

`devUrl` не задан — Tauri отдаёт файлы напрямую из `src/` (`frontendDist: "../src"`), отдельный HTTP-сервер не требуется. Для чистой проверки в браузере (только визуал и демо-адаптер в памяти) можно поднять `node scripts/serve.mjs` и открыть `http://127.0.0.1:4173/`.

## 4. Сборка release и установщика NSIS

Автоматический скрипт (сам ищет Visual Studio через `vswhere.exe` и настраивает MSVC окружение):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build-release.ps1
```

Или вручную из «x64 Native Tools Command Prompt for VS»:

```powershell
npm install
npx tauri build
```

Результаты сборки:

- исполняемый файл: `src-tauri/target/release/profinst.exe`;
- **установщик NSIS:** `src-tauri/target/release/bundle/nsis/ProfInst_1.0.0_x64-setup.exe`.

## 5. Офлайн-работа установщика и WebView2

В `src-tauri/tauri.conf.json` настроено:

- `bundle.windows.webviewInstallMode = { "type": "offlineInstaller", "silent": true }` — при сборке `tauri-cli` скачивает полный офлайн-установщик Microsoft Edge WebView2 (~130 МБ, один раз на машине разработчика) и встраивает его внутрь NSIS `.exe`. На целевом ПК с Windows 10 **без интернета** установщик проверяет наличие рантайма и при необходимости ставит его из вложенного пакета;
- `installMode: "currentUser"` — установка в профиль пользователя (`%LOCALAPPDATA%\Programs\ProfInst` по умолчанию) **без прав администратора и без UAC** — удобно для офлайн-работ на сервисных ПК;
- русский язык установщика в списке `languages: ["Russian", "English"]` (выбирается язык ОС автоматически);
- ярлыки: меню «Пуск» (`Пуск\ProfInst\ProfInst.lnk`) и рабочий стол (`ProfInst.lnk`, см. хук `src-tauri/nsis/installer-hooks.nsh`). Обновление поверх предыдущей версии не удаляет `%APPDATA%\ru.profinst.app\` и сохраняет базу и фотографии.

Размер итогового установщика примерно 140–170 МБ (из-за вложенного офлайн-пакета WebView2) — это ожидаемо для гарантированной офлайн-установки.

## 6. Пути данных и переменная окружения для стендов

Постоянный `identifier` приложения: `ru.profinst.app` (не меняйте его — иначе при обновлении программа откроет пустую базу по новому пути).

| Данные | Путь по умолчанию |
|---|---|
| База SQLite | `%APPDATA%\ru.profinst.app\profinst.db` |
| Фотографии | `%APPDATA%\ru.profinst.app\photos\<tool_id>\<uuid>.<ext>` |
| Журнал | `%APPDATA%\ru.profinst.app\logs\profinst.log.ГГГГ-ММ-ДД` |
| Временные HTML | `%APPDATA%\ru.profinst.app\tmp\` |

Для изолированных автотестов и стендовых прогонов можно переопределить каталог данных переменной окружения `PROFINST_DATA_DIR` (указывается до запуска `profInst.exe` / `profinst.exe`). В штатной эксплуатации переменная не задаётся.

## 7. Проверка перед сдачей на новой сборке

1. `cargo test` — зелёный (12 тестов).
2. Установить `ProfInst_1.0.0_x64-setup.exe` на чистую ВМ Windows 10 x64 с отключённой сетью.
3. Проверить ярлыки на рабочем столе и в меню «Пуск», запуск без серверов.
4. Пройти сценарии раздела 16 ТЗ (17 критериев): механики/инструменты/несколько фото, выдача/возврат/списание/потеря, минусовый остаток, даты, отмена и запрет повторной отмены, скрытие механика, перезапуск с незаполненным черновиком, `NULL ≠ 0`, излишек при учёте `0`, неизменность закрытой инвентаризации, отсутствие автосписаний, 3 документа в предпросмотре / печати / PDF с кириллицей, акт без расхождений, помещение в 1920×1080.
