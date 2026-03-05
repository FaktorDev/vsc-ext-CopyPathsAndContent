"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __generator = (this && this.__generator) || function (thisArg, body) {
    var _ = { label: 0, sent: function() { if (t[0] & 1) throw t[1]; return t[1]; }, trys: [], ops: [] }, f, y, t, g = Object.create((typeof Iterator === "function" ? Iterator : Object).prototype);
    return g.next = verb(0), g["throw"] = verb(1), g["return"] = verb(2), typeof Symbol === "function" && (g[Symbol.iterator] = function() { return this; }), g;
    function verb(n) { return function (v) { return step([n, v]); }; }
    function step(op) {
        if (f) throw new TypeError("Generator is already executing.");
        while (g && (g = 0, op[0] && (_ = 0)), _) try {
            if (f = 1, y && (t = op[0] & 2 ? y["return"] : op[0] ? y["throw"] || ((t = y["return"]) && t.call(y), 0) : y.next) && !(t = t.call(y, op[1])).done) return t;
            if (y = 0, t) op = [op[0] & 2, t.value];
            switch (op[0]) {
                case 0: case 1: t = op; break;
                case 4: _.label++; return { value: op[1], done: false };
                case 5: _.label++; y = op[1]; op = [0]; continue;
                case 7: op = _.ops.pop(); _.trys.pop(); continue;
                default:
                    if (!(t = _.trys, t = t.length > 0 && t[t.length - 1]) && (op[0] === 6 || op[0] === 2)) { _ = 0; continue; }
                    if (op[0] === 3 && (!t || (op[1] > t[0] && op[1] < t[3]))) { _.label = op[1]; break; }
                    if (op[0] === 6 && _.label < t[1]) { _.label = t[1]; t = op; break; }
                    if (t && _.label < t[2]) { _.label = t[2]; _.ops.push(op); break; }
                    if (t[2]) _.ops.pop();
                    _.trys.pop(); continue;
            }
            op = body.call(thisArg, _);
        } catch (e) { op = [6, e]; y = 0; } finally { f = t = 0; }
        if (op[0] & 5) throw op[1]; return { value: op[0] ? op[1] : void 0, done: true };
    }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
var vscode = require("vscode");
var path = require("path");
function toWorkspaceRelative(p) {
    var _a;
    var wf = (_a = vscode.workspace.workspaceFolders) === null || _a === void 0 ? void 0 : _a[0];
    if (!wf)
        return p;
    var rel = path.relative(wf.uri.fsPath, p);
    return rel && !rel.startsWith("..") ? rel : p;
}
function formatOutput(items) {
    var _a;
    var t = "```";
    var out = items.map(function (x) { return x.display; }).join("\n") + "\n\n";
    for (var _i = 0, items_1 = items; _i < items_1.length; _i++) {
        var it = items_1[_i];
        out += it.display + "\n";
        out += t + "text\n";
        out += it.missing ? "[ПОМИЛКА: Файл не знайдено/недоступний]" : ((_a = it.text) !== null && _a !== void 0 ? _a : "");
        if (!out.endsWith("\n"))
            out += "\n";
        out += t + "\n\n";
    }
    return out;
}
function readText(uri) {
    return __awaiter(this, void 0, void 0, function () {
        var bytes;
        return __generator(this, function (_a) {
            switch (_a.label) {
                case 0: return [4 /*yield*/, vscode.workspace.fs.readFile(uri)];
                case 1:
                    bytes = _a.sent();
                    return [2 /*return*/, Buffer.from(bytes).toString("utf8")];
            }
        });
    });
}
function activate(context) {
    var _this = this;
    var cmd = vscode.commands.registerCommand("fgs.copyPathsAndContents", function (uri, uris) { return __awaiter(_this, void 0, void 0, function () {
        var picked, items, _i, picked_1, u, stat, abs, display, text, _a, abs, display, out;
        return __generator(this, function (_b) {
            switch (_b.label) {
                case 0:
                    picked = (uris && uris.length ? uris : uri ? [uri] : []).filter(function (u) { return u.scheme === "file"; });
                    if (!picked.length) {
                        vscode.window.showWarningMessage("Вибери один або кілька файлів у Explorer і виклич команду.");
                        return [2 /*return*/];
                    }
                    items = [];
                    _i = 0, picked_1 = picked;
                    _b.label = 1;
                case 1:
                    if (!(_i < picked_1.length)) return [3 /*break*/, 7];
                    u = picked_1[_i];
                    _b.label = 2;
                case 2:
                    _b.trys.push([2, 5, , 6]);
                    return [4 /*yield*/, vscode.workspace.fs.stat(u)];
                case 3:
                    stat = _b.sent();
                    if (stat.type & vscode.FileType.Directory)
                        return [3 /*break*/, 6];
                    abs = u.fsPath;
                    display = toWorkspaceRelative(abs);
                    return [4 /*yield*/, readText(u)];
                case 4:
                    text = _b.sent();
                    items.push({ abs: abs, display: display, text: text });
                    return [3 /*break*/, 6];
                case 5:
                    _a = _b.sent();
                    abs = u.fsPath;
                    display = toWorkspaceRelative(abs);
                    items.push({ abs: abs, display: display, missing: true });
                    return [3 /*break*/, 6];
                case 6:
                    _i++;
                    return [3 /*break*/, 1];
                case 7:
                    if (!items.length) {
                        vscode.window.showWarningMessage("Немає файлів (можливо, вибрані папки).");
                        return [2 /*return*/];
                    }
                    out = formatOutput(items);
                    return [4 /*yield*/, vscode.env.clipboard.writeText(out)];
                case 8:
                    _b.sent();
                    vscode.window.setStatusBarMessage("Copied ".concat(items.length, " file(s)"), 2000);
                    return [2 /*return*/];
            }
        });
    }); });
    context.subscriptions.push(cmd);
}
function deactivate() { }
