# Instance Transport (传送门)

<div align="center">

[![SiYuan Version](https://img.shields.io/badge/SiYuan-v3.8.3+-6200ee.svg)](https://github.com/siyuan-note/siyuan)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/github/v/release/famotime/siyuan-instance-transport?color=green)](https://github.com/famotime/siyuan-instance-transport/releases)

**One-click "AirDrop" for SiYuan Note: effortlessly send documents, assets, and databases across instances to the exact folder you choose.**

[English](./README.md) · [简体中文](./README_zh_CN.md)

</div>

---

## 🌟 What Problems Does It Solve?

Many SiYuan Note users work with more than one vault or instance every day. Common scenarios include:

- **📱 Large Main Vault + Lightweight Mobile Sync**: When your primary knowledge base grows too large for full mobile sync, syncing everything to your phone becomes slow and heavy. A practical workflow is to sync only a small secondary vault containing a handful of active documents to your phone. After editing on mobile and syncing back to your computer, **Instance Transport lets you send those updated documents straight into your main vault**—keeping mobile fast without tedious manual export/import.
- **🛠️ Multi-Instance Plugin / Theme / Widget Testing**: Developers frequently need real, richly formatted documents from their main vault inside a sandbox instance, without risking data corruption or broken block references in production.
- **🏠 Multi-Vault Organization & Archiving**: Quickly deliver selected notes, chapters, or database pages one-way to a backup instance on your LAN, home NAS, or Docker server.

> ❌ **Traditional cross-instance workflow**:  
> `Export .sy.zip` ➔ `Locate the downloaded zip` ➔ `Switch to the target instance` ➔ `Find the destination notebook & folder` ➔ `Manually import` ➔ `Refresh the file tree` ➔ `Worry about duplicate or overwritten databases`

> ✨ **With Instance Transport**:  
> **One click (or one hotkey) sends the document—along with images, attachments, and databases—straight to the target folder.**  
> Packaging, folder creation, database conflict checks, remote filetree reload, and arrival notifications all happen automatically.

---

## 🎯 Use Cases & User Value

| Use Case | Pain Point | Value Provided |
| :--- | :--- | :--- |
| **📱 Large Vault + Mobile Sub-Vault** | Full mobile sync on a huge main vault is slow and storage-heavy; manually moving edited notes back from a small vault is error-prone. | **Stay Light on Mobile, Return in One Click**: Sync only a small vault on your phone, then send edited notes directly back to the target folder in your main vault with assets and block attributes intact. |
| **🛠️ Multi-Instance Debugging** | Testing plugins/themes/widgets directly in a production vault is risky, and restarted test instances may switch ports. | **Risk-Free Testing & Auto-Follow Ports**: Send real documents to your sandbox in seconds; with auto-discovery enabled, changed ports are re-detected automatically. |
| **🗄️ Documents with Databases** | Repeatedly sending documents containing Attribute Views can create duplicate copies or accidentally overwrite newer rows on the target side. | **Visual Diff & Automatic Backup**: Detects matching databases (including relation-linked ones), shows field/row/view differences, and automatically backs up the target database before overwriting. |
| **📦 Archiving & Batch Distribution** | Moving multiple notes to a backup vault, LAN machine, or Docker instance requires repetitive manual steps. | **Batch Send to Any Subfolder**: Multi-select documents and send them in one go—no plugin needed on the target instance and no third-party cloud relay required. |

---

## ✨ Key Features

### 1. Flexible Entry Points & Custom Target Paths
- **Top Bar Icon**: Click the top bar icon to send the active document immediately.
- **Filetree Context Menu**: Right-click any document to send it, or multi-select with `Ctrl`/`Cmd` or `Shift` to batch-send multiple documents.
- **Document Menu**: Trigger transport from the editor title icon or the breadcrumb "More" menu.
- **Global Hotkey**: Press `Alt + Shift + T` (macOS: `⌥ ⇧ T`) to send the active document; when window focus is ambiguous, a confirmation prompt helps prevent sending the wrong document.
- **Custom Destination Path**: Choose both the target notebook and a subfolder path (e.g., `/Inbox/Drafts`); missing folders are created automatically.

### 2. Smart Database (Attribute View) Conflict Detection & Backup
When a transported document includes databases (including databases pulled in via relation fields), the plugin checks the target instance before sending:
- **Accurate Matching**: Matches by database ID and name, letting you pick the exact target candidate when multiple matches exist.
- **Clear Side-by-Side Comparison**: Displays added/removed/type-changed fields, row count deltas, view counts, and document locations, plus warnings when multiple mirrored views reference the target database.
- **Per-Item or Batch Decisions**: Choose **Overwrite** or **Copy** individually or apply a batch choice across all conflicts.
- **Safety Backup**: Before overwriting, the plugin automatically backs up the existing target database under `/data/storage/petal/siyuan-instance-transport/av-backups`. Encrypted notebook restrictions are detected and protected (copy or cancel only).

### 3. Automatic Instance Discovery
- **Local & LAN Discovery**: Automatically discovers other running SiYuan instances on your machine (including dynamic ports) and on the same local network.
- **Easy Multi-Instance Switching**: Displays discovered candidates with labels (`Local` / `LAN`), version numbers, and token requirements so you can switch targets with one click.
- **Silent Recovery on Restart**: Checks target reachability in the background on startup and automatically re-discovers and retries if a send fails due to a changed port.
- **Quick Manual Entry**: One-click port presets (`3158`, `6806`, `6517`) or manual entry for any LAN/remote address.

### 4. Faithful, Reliable Transfers
- **Native Fidelity**: Powered by SiYuan's native export/import APIs to preserve document structure, block attributes, references, and embedded images/PDFs/attachments.
- **Remote Sync & Feedback**: Optionally reloads the destination filetree automatically and pops up an arrival notification on the target instance.
- **Auth & Environment Compatibility**: Supports API Token authentication, automatically clears stale tokens on 401 mismatches and retries, and transparently routes HTTPS-to-HTTP requests through SiYuan's kernel proxy.
- **Progress, Retry Safety & Sync-Friendly Config**: Shows live progress and final summaries (including database actions and backups), guards retries against duplicate imports, auto-saves settings, and prevents older synced snapshots from overwriting newer local config.

---

## 🚀 Quick Start in 3 Steps

### Step 1: Configure Your Target Instance

1. Open **Instance Transport** in SiYuan plugin settings.
2. (Optional) Enter a custom **Instance Name** (e.g., `Main Vault`, `Sandbox`, `Home NAS`).
3. Set the **Target Instance URL**:
   - Turn on **Auto-Detect** to discover and pick local or LAN instances automatically; or
   - Enter the URL manually (e.g., `http://127.0.0.1:6517` or a LAN IP), or click a quick port preset.
4. (Optional) Enter the target's **API Token** if authentication is enabled.
5. Click **Test Connection & Refresh** to load open notebooks from the target instance.
6. Select the **Target Notebook** and optionally set a **Target Path** (e.g., `/Inbox`; leave empty or `/` for the notebook root). Changes are saved automatically.

![Setting Preview](https://raw.githubusercontent.com/famotime/siyuan-instance-transport/master/preview.png)

### Step 2: Transport Documents

- **Top Bar Icon**: Click the Instance Transport icon to send the active document.
- **Single Doc**: Right-click a document in the filetree ➔ **Transport to <Instance Name>**.
- **Batch Docs**: Multi-select documents in the filetree ➔ right-click **Batch Transport to <Instance Name> (N)**.
- **Doc Menu**: Click the editor title icon or breadcrumb "More" menu ➔ **Transport to <Instance Name>**.
- **Hotkey**: Press `Alt + Shift + T` (macOS: `⌥ ⇧ T`) while editing.

If matching databases are found on the target instance, review the comparison dialog and choose **Overwrite** or **Copy** before proceeding.

### Step 3: Check the Destination

Progress and final results (including destination path and any database handling summary) are shown in the current window. When remote sync options are enabled, the target instance automatically refreshes its file tree and displays an arrival notification.

---

## ⚙️ Configuration Reference

| Setting | Description | Default |
| :--- | :--- | :--- |
| **Instance Name** | Custom name displayed in menus and notifications | `Target Instance` |
| **Target Instance URL** | HTTP/HTTPS address of the target SiYuan instance | `http://127.0.0.1:6517` |
| **Auto-Detect** | Discover local/LAN instances and auto re-detect on unreachable targets | `Disabled` |
| **API Token** | Target auth token (Settings -> Auth -> API Token on target) | Empty |
| **Target Notebook** | Destination notebook loaded after testing connection | None (Required) |
| **Target Path** | Subfolder inside the target notebook (auto-created if missing) | `/` |
| **Auto Reload Filetree** | Reloads the target instance's file tree after transport | `Enabled` |
| **Remote Notification** | Shows an arrival notification bubble on the target instance | `Enabled` |

---

## ❓ FAQ

### Q1: Does the target instance need this plugin installed?
> **No.** The target only needs to be a running SiYuan Note instance (Windows / macOS / Linux / Docker, desktop or browser) with its HTTP/HTTPS API reachable.

### Q2: Are images, PDFs, and attachments transferred too?
> **Yes.** Using SiYuan's native package mechanism, embedded images, audio/video, PDFs, and other assets are packaged and restored on the target side.

### Q3: Will sending a document with databases silently overwrite existing data?
> **No.** When a matching database ID or name is found on the target side, a comparison dialog lets you choose **Overwrite** or **Copy**. Overwriting automatically backs up the existing target database first.

### Q4: For the large-vault + mobile sub-vault workflow, does my phone need this plugin?
> **Usually not.** Sync the lightweight sub-vault on your phone for editing, then once synced back to your computer, use Instance Transport on desktop to send updated documents straight into your main vault.

### Q5: What if the target requires authentication or changes ports on restart?
> Enter the target's **API Token** if authentication is enabled. If the target uses dynamic ports, enable **Auto-Detect** so the plugin can automatically rediscover it on startup or after a failed send.

### Q6: How do I customize the hotkey?
> Go to SiYuan **Settings ➔ Hotkeys ➔ Plugin Hotkeys** and find **Instance Transport: Transport Current Document to Target Instance**.

---

## 📄 Feedback & License

Found an issue or have a suggestion? Please open an issue on [GitHub Issues](https://github.com/famotime/siyuan-instance-transport/issues).

Licensed under the [MIT License](./LICENSE).
