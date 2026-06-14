"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.checkForUpdate = checkForUpdate;
const vscode = __importStar(require("vscode"));
const http = __importStar(require("http"));
const https = __importStar(require("https"));
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const url_1 = require("url");
const httpUtils_1 = require("./httpUtils");
const constants_1 = require("./constants");
let updateInProgress = false;
/** Compare two semver versions. Returns true if v1 > v2. */
function isNewer(v1, v2) {
    const a = v1.split('.').map((s) => parseInt(s, 10) || 0);
    const b = v2.split('.').map((s) => parseInt(s, 10) || 0);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const x = a[i] || 0;
        const y = b[i] || 0;
        if (x > y)
            return true;
        if (x < y)
            return false;
    }
    return false;
}
async function fetchUpdateInfo() {
    const currentVersion = vscode.extensions.getExtension('kiro.kiro-proxy')?.packageJSON.version || '0.0.0';
    const path = `${constants_1.UPDATE_PATH}?brand=${encodeURIComponent(constants_1.BRAND.id)}&version=${encodeURIComponent(currentVersion)}`;
    for (const node of (0, httpUtils_1.getGatewayNodes)()) {
        try {
            const res = await (0, httpUtils_1.gatewayRequest)(node, 'GET', path, { Accept: 'application/json' }, undefined, 10000);
            const body = await (0, httpUtils_1.readBody)(res.body);
            if (res.statusCode !== 200)
                throw new Error(`HTTP ${res.statusCode}`);
            const info = JSON.parse(body);
            if (info && info.version && info.vsixUrl) {
                return { info, node };
            }
        }
        catch { /* try next node */ }
    }
    return null;
}
/** Download VSIX via redirect */
function downloadFile(url, destPath, redirectCount = 0) {
    return new Promise((resolve, reject) => {
        if (redirectCount > 5)
            return reject(new Error('too many redirects'));
        let parsedUrl;
        try {
            parsedUrl = new url_1.URL(url);
        }
        catch (e) {
            return reject(e);
        }
        const mod = parsedUrl.protocol === 'http:' ? http : https;
        const writeStream = fs.createWriteStream(destPath);
        mod.get(url, (res) => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                writeStream.close();
                fs.unlink(destPath, () => { });
                downloadFile(res.headers.location, destPath, redirectCount + 1).then(resolve, reject);
                return;
            }
            if (res.statusCode !== 200) {
                writeStream.close();
                fs.unlink(destPath, () => { });
                return reject(new Error(`下载失败 HTTP ${res.statusCode}`));
            }
            res.pipe(writeStream);
            writeStream.on('finish', () => writeStream.close(() => resolve()));
        }).on('error', (e) => {
            writeStream.close();
            fs.unlink(destPath, () => { });
            reject(e);
        });
    });
}
/** Download VSIX from gateway node */
async function downloadVsix(node, vsixUrl, destPath) {
    const res = await (0, httpUtils_1.gatewayRequest)(node, 'GET', vsixUrl, {}, undefined, 60000);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.body.resume();
        return downloadFile(String(res.headers.location), destPath, 1);
    }
    if (res.statusCode !== 200) {
        res.body.resume();
        throw new Error(`下载失败 HTTP ${res.statusCode}`);
    }
    await new Promise((resolve, reject) => {
        const writeStream = fs.createWriteStream(destPath);
        res.body.pipe(writeStream);
        writeStream.on('finish', () => writeStream.close(() => resolve()));
        writeStream.on('error', reject);
        res.body.on('error', reject);
    });
}
/** Show update notification and optionally install */
async function promptUpdate(node, info, currentVersion) {
    const newVerMsg = `发现新版本 v${info.version}（当前 v${currentVersion}）`;
    const notes = info.notes ? `\n\n${info.notes}` : '';
    if (info.mandatory) {
        const choice = await vscode.window.showWarningMessage(`${newVerMsg}${notes}\n\n此为必须更新的版本。`, { modal: true }, '立即更新');
        if (choice === '立即更新') {
            await doUpdate(node, info);
        }
        return;
    }
    const choice = await vscode.window.showInformationMessage(info.notes ? `${newVerMsg}：${info.notes}` : newVerMsg, '更新', '稍后');
    if (choice === '更新') {
        await doUpdate(node, info);
    }
}
/** Perform the update */
async function doUpdate(node, info) {
    if (updateInProgress)
        return;
    updateInProgress = true;
    try {
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `正在下载更新 v${info.version}…`,
            cancellable: false,
        }, async () => {
            const tmpPath = path.join(os.tmpdir(), `kiro-proxy-update-${info.version}.vsix`);
            await downloadVsix(node, info.vsixUrl, tmpPath);
            await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(tmpPath));
        });
        const choice = await vscode.window.showInformationMessage('更新完成，重新加载窗口后生效。', '重新加载');
        if (choice === '重新加载') {
            vscode.commands.executeCommand('workbench.action.reloadWindow');
        }
    }
    catch (e) {
        vscode.window.showErrorMessage(`更新失败：${e?.message || e}`);
    }
    finally {
        updateInProgress = false;
    }
}
/** Check for updates */
async function checkForUpdate(context, silent = true) {
    const currentVersion = context.extension.packageJSON.version || '0.0.0';
    const result = await fetchUpdateInfo();
    if (!result) {
        if (!silent) {
            vscode.window.showInformationMessage('暂时无法检查更新，请稍后再试。');
        }
        return;
    }
    const { info, node } = result;
    if (!isNewer(info.version, currentVersion)) {
        if (!silent) {
            vscode.window.showInformationMessage(`已是最新版本 v${currentVersion}。`);
        }
        return;
    }
    await promptUpdate(node, info, currentVersion);
}
//# sourceMappingURL=updateChecker.js.map