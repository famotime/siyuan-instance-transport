# Instance Transport (实例文档传送)

<div align="center">

[![SiYuan Version](https://img.shields.io/badge/SiYuan-v3.8.3+-6200ee.svg)](https://github.com/siyuan-note/siyuan)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/github/v/release/famotime/siyuan-instance-transport?color=green)](https://github.com/famotime/siyuan-instance-transport/releases)

**One-click "AirDrop" for SiYuan Note: Effortlessly transport documents across different instances in milliseconds.**

[English](./README.md) · [简体中文](./README_zh_CN.md)

</div>

---

## 🌟 Why Instance Transport?

When working with SiYuan Note, users and developers often run multiple instances simultaneously (e.g., **Primary Production Vault** vs. **Plugin/Theme Testing Vault**, **Local Sandbox**, or **Home Server / Docker Instance**).

Moving a real document from your main workspace to a test instance used to be a tedious, multi-step chore:

> ❌ **Traditional Cross-Instance Workflow:**  
> `Export .sy.zip in main vault` ➔ `Locate downloaded zip file in filesystem` ➔ `Switch window to target instance` ➔ `Find destination notebook` ➔ `Manually upload & import .sy.zip` ➔ `Manually reload file tree`

✨ **With "Instance Transport":**  
> ✔️ **Just 1 Click (or 1 Shortcut), Arrives in Milliseconds!**  
> The plugin automatically handles packaging, network transfer, remote importing, silent filetree reloading, and notification bubbles on the destination instance.

---

## 🎯 Use Cases & User Value

| Use Case | Pain Point | Solution & Value |
| :--- | :--- | :--- |
| **🛠️ Plugin / Theme / Widget Development** | Need real and complex rich-text documents for layout testing, but experimenting directly in production risks polluting notes and corrupting block refs. | **Isolated Sandbox Testing**: AirDrop real documents to your development instance (e.g. `127.0.0.1:6517`) with a single click, completely risk-free. |
| **📦 Cross-Instance Backup & Archiving** | Quickly archive specific articles or chapters to a secondary backup instance on your LAN or home server. | **Lossless Fidelity**: Preserves all block attributes, layout structures, and embedded assets/attachments without needing cloud sync overhead. |
| **⚡ Knowledge Base Experimentation** | Trying out bulk text replacement, scripts, or structural reorganization in a clean sandbox. | **Instant Multi-Doc Transfer**: Batch-select multiple documents and deploy them to test environments in seconds. |

---

## ✨ Key Features

- ⚡ **Lightning-Fast One-Click Transport**
  - **DocTree Context Menu**: Right-click any document in the tree and select `Transport to Test Instance`.
  - **Batch Selection Support**: Select multiple documents with `Ctrl`/`Cmd` or `Shift` and batch-transport them at once.
  - **Global Hotkey**: Press `Alt + Shift + T` (macOS: `⌥ ⇧ T`) while reading/editing to immediately transport the active document.
- 🔄 **Automated Remote Sync & Feedback**
  - **Auto Reload Filetree**: Automatically tells the destination instance to silently refresh its file tree—no manual `F5` needed.
  - **Remote Notification**: Pops up an arrival notification bubble in the bottom-right corner of the target instance.
- 🎯 **Zero-Configuration Onboarding & Smart Discovery**
  - **One-Click Connection Test**: Automatically tests connectivity and dynamically populates the list of open notebooks in the target instance.
  - **Quick Port Presets**: Single-click quick fill for standard SiYuan ports like `6517` and `6806`.
  - **API Token Auth**: Full support for authenticated environments requiring an API Token.
- 🛡️ **Native Kernel-Level Fidelity & Safety**
  - Powered by SiYuan's native standard kernel import/export APIs. All block properties, references, and embedded assets (images, PDFs, media) remain 100% intact.

---

## 🚀 Quick Start in 3 Steps

### Step 1: Configure Target Instance

1. Click the **"Instance Transport" icon** on the SiYuan top bar.
2. (Optional) Enter an **Instance Name** (e.g., `Sandbox`, `Home NAS`; defaults to `Target Instance` if empty).
3. Enter the **Target Instance URL** (e.g., `http://127.0.0.1:6517` or LAN IP).
4. (Optional) Enter the **API Token** if your target instance has authentication enabled.
5. Click **"Test Connection & Refresh Notebooks"** to fetch available notebooks.
6. Select the **Target Notebook** from the dropdown list.

![Setting Preview](./preview.png)

### Step 2: Transport Documents

Transport documents via your preferred method (the instance name in context menus automatically reflects your custom setting):

- **Method A (Single Doc)**: Right-click the document in the filetree ➔ select **"Transport to <Instance Name>"**.
- **Method B (Batch Docs)**: Multi-select documents in the filetree ➔ right-click and select **"Batch Transport to <Instance Name>"**.
- **Method C (Doc Menu)**: Click the document icon or breadcrumb "More" menu on top of the editor ➔ select **"Transport to <Instance Name>"**.
- **Method D (Hotkey)**: While editing a document ➔ press `Alt + Shift + T` (macOS: `⌥ ⇧ T`).

### Step 3: Check Destination

Once transported, a success alert will appear, and the target instance will automatically reload its tree and display an arrival bubble. Your document is ready to use!

---

## ⚙️ Configuration Reference

| Setting | Description | Default |
| :--- | :--- | :--- |
| **Instance Name** | Custom display name for the target instance in menus and alerts | `Target Instance` |
| **Target Instance URL** | HTTP address where the target SiYuan kernel is listening | `http://127.0.0.1:6517` |
| **API Token** | Target instance auth token (Found in target's "Settings -> About -> API Token") | Empty |
| **Target Notebook** | Destination notebook where transported documents will land | None (Required) |
| **Auto Reload Filetree** | Automatically reloads filetree on target instance after transfer | `Enabled` |
| **Remote Notification** | Shows an arrival message bubble on target instance | `Enabled` |

---

## ❓ FAQ

### Q1: Does the target instance need this plugin installed?
> **No!**  
> The target instance only needs to be a running SiYuan Note instance (Desktop, Docker, Server, etc.) with its HTTP kernel API accessible.

### Q2: Will embedded images and attachments be transferred?
> **Yes!**  
> The plugin uses SiYuan's standard package mechanism (`.sy.zip`), ensuring all images, PDFs, and assets referenced by the document are packaged and restored faithfully.

### Q3: How do I customize the hotkey?
> Go to SiYuan `Settings ➔ Hotkeys ➔ Plugin Hotkeys`, find **"Transport Current Document to Target Instance"**, and customize it.

---

## 🛠️ Development

```bash
pnpm install       # Install dependencies (pnpm only)
pnpm dev           # Watch build; set VITE_SIYUAN_WORKSPACE_PATH to deploy into a SiYuan workspace
pnpm build         # Production build + package.zip verification
pnpm typecheck     # TypeScript type check
pnpm test          # Run the automated test suite (Vitest + happy-dom)
pnpm test:watch    # Run tests in watch mode
```

The test suite lives in `tests/` and covers the transport layer, orchestration flow, instance discovery inputs, and the setting dialog. See [docs/project-structure.md](./docs/project-structure.md) for the full module map, and [docs/refactor-plan.md](./docs/refactor-plan.md) for the refactoring history.

---

## 📄 License

This project is licensed under the [MIT License](./LICENSE). Contributions and issues are welcome!
