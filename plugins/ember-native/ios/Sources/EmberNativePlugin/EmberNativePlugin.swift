// Emberline's bridge to iOS. The editor itself is the same web code as on the PC; this gives it
// what a web page can't do: run FFmpeg on the device, read and write files (including your
// iCloud Drive › Emberline folder), pick photos/videos, keep keys in the Keychain, scan the
// pairing QR code, share/save exports, and make web requests that apps may make but pages can't.
import Foundation
import UIKit
import Capacitor
import ffmpegkit
import PhotosUI
import UniformTypeIdentifiers
import VisionKit
import Security

@objc(EmberNativePlugin)
public class EmberNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EmberNativePlugin"
    public let jsName = "EmberNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stat", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readdir", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mkdir", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rename", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copyFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ensureLocal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ffmpeg", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ffmpegCancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ffprobe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "download", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "upload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickMedia", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFolder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restoreFolder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanQR", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openURL", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keychainGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keychainSet", returnType: CAPPluginReturnPromise),
    ]

    private let fm = FileManager.default
    private let io = DispatchQueue(label: "emberline.io", qos: .userInitiated, attributes: .concurrent)
    private let lock = NSLock()
    private var sessions: [String: FFmpegSession] = [:]   // running exports, by our job id (so they can be cancelled)
    private var finishedEarly: Set<String> = []          // jobs that finished before they were recorded above
    private var running = 0                      // FFmpeg jobs in progress (screen stays on meanwhile)
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var pickerCall: CAPPluginCall?
    private var pickerKind = ""
    private var scanCall: CAPPluginCall?
    private static let folderKey = "emberline.folderBookmark"

    // MARK: - Info

    @objc func info(_ call: CAPPluginCall) {
        let fm = self.fm
        func dir(_ d: FileManager.SearchPathDirectory) -> String { fm.urls(for: d, in: .userDomainMask)[0].path }
        let env = ProcessInfo.processInfo.environment
        let documents = dir(.documentDirectory), library = dir(.libraryDirectory), caches = dir(.cachesDirectory)
        DispatchQueue.main.async {
            call.resolve([
                "documents": documents,
                "library": library,
                "caches": caches,
                "tmp": NSTemporaryDirectory(),
                "device": UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone",
                "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0",
                "build": Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1",
                "selfTest": env["EMBER_SELFTEST"] ?? "",
            ])
        }
    }

    // MARK: - Files

    private func fail(_ call: CAPPluginCall, _ error: Error, path: String = "") {
        let ns = error as NSError
        let missing = (ns.domain == NSCocoaErrorDomain && (ns.code == NSFileNoSuchFileError || ns.code == NSFileReadNoSuchFileError))
            || (ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOENT))
        call.reject(missing ? "ENOENT: no such file or directory, '\(path)'" : error.localizedDescription, missing ? "ENOENT" : "EIO")
    }

    private func onIO(_ call: CAPPluginCall, _ work: @escaping () throws -> Void) {
        io.async {
            do { try work() } catch { self.fail(call, error, path: call.getString("path") ?? call.getString("from") ?? "") }
        }
    }

    /** Makes sure an iCloud file is actually on this device (downloads it if needed, waits). */
    private func ensureDownloaded(_ url: URL) {
        let isCloud = (try? url.resourceValues(forKeys: [.isUbiquitousItemKey]).isUbiquitousItem) ?? false
        let placeholder = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).icloud")
        if !isCloud && !fm.fileExists(atPath: placeholder.path) { return }
        try? fm.startDownloadingUbiquitousItem(at: url)
        var coordError: NSError?
        NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: url, options: [], error: &coordError) { _ in }
    }

    @objc func readFile(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { return call.reject("path is required") }
        onIO(call) {
            let url = URL(fileURLWithPath: path)
            self.ensureDownloaded(url)
            let data = try Data(contentsOf: url)
            if call.getString("encoding") == "utf8" {
                call.resolve(["data": String(decoding: data, as: UTF8.self)])
            } else {
                call.resolve(["data": data.base64EncodedString()])
            }
        }
    }

    @objc func writeFile(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let text = call.getString("data") else { return call.reject("path and data are required") }
        onIO(call) {
            let url = URL(fileURLWithPath: path)
            try self.fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data: Data
            if call.getString("encoding") == "utf8" {
                data = Data(text.utf8)
            } else {
                guard let d = Data(base64Encoded: text) else { throw NSError(domain: "Emberline", code: 1, userInfo: [NSLocalizedDescriptionKey: "Bad file data"]) }
                data = d
            }
            try data.write(to: url, options: .atomic)
            call.resolve()
        }
    }

    @objc func stat(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { return call.reject("path is required") }
        onIO(call) {
            let url = URL(fileURLWithPath: path)
            var target = path
            if !self.fm.fileExists(atPath: path) {
                // Not downloaded yet from iCloud (older iOS shows a ".name.icloud" stand-in).
                let ph = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).icloud").path
                if self.fm.fileExists(atPath: ph) { target = ph } else { throw NSError(domain: NSCocoaErrorDomain, code: NSFileNoSuchFileError) }
            }
            let a = try self.fm.attributesOfItem(atPath: target)
            let type = a[.type] as? FileAttributeType
            call.resolve([
                "size": (a[.size] as? NSNumber)?.doubleValue ?? 0,
                "mtimeMs": ((a[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0) * 1000,
                "isFile": type != .typeDirectory,
                "isDirectory": type == .typeDirectory,
            ])
        }
    }

    @objc func readdir(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { return call.reject("path is required") }
        onIO(call) {
            let items = try self.fm.contentsOfDirectory(at: URL(fileURLWithPath: path), includingPropertiesForKeys: [.isDirectoryKey], options: [])
            var out: [JSObject] = []
            for u in items {
                var name = u.lastPathComponent
                if name.hasPrefix("."), name.hasSuffix(".icloud") { name = String(name.dropFirst().dropLast(7)) }
                else if name.hasPrefix(".") { continue }
                let isDir = (try? u.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                out.append(["name": name, "isFile": !isDir, "isDirectory": isDir])
            }
            call.resolve(["entries": out])
        }
    }

    @objc func mkdir(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { return call.reject("path is required") }
        onIO(call) {
            try self.fm.createDirectory(atPath: path, withIntermediateDirectories: true)
            call.resolve()
        }
    }

    @objc func rm(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { return call.reject("path is required") }
        onIO(call) {
            if self.fm.fileExists(atPath: path) { try self.fm.removeItem(atPath: path) }
            else if !(call.getBool("force") ?? false) { throw NSError(domain: NSCocoaErrorDomain, code: NSFileNoSuchFileError) }
            call.resolve()
        }
    }

    @objc func rename(_ call: CAPPluginCall) {
        guard let from = call.getString("from"), let to = call.getString("to") else { return call.reject("from and to are required") }
        onIO(call) {
            let src = URL(fileURLWithPath: from), dst = URL(fileURLWithPath: to)
            if self.fm.fileExists(atPath: to) { _ = try self.fm.replaceItemAt(dst, withItemAt: src) }
            else { try self.fm.moveItem(at: src, to: dst) }
            call.resolve()
        }
    }

    @objc func copyFile(_ call: CAPPluginCall) {
        guard let from = call.getString("from"), let to = call.getString("to") else { return call.reject("from and to are required") }
        onIO(call) {
            let src = URL(fileURLWithPath: from)
            self.ensureDownloaded(src)
            if self.fm.fileExists(atPath: to) { try self.fm.removeItem(atPath: to) }
            try self.fm.createDirectory(at: URL(fileURLWithPath: to).deletingLastPathComponent(), withIntermediateDirectories: true)
            try self.fm.copyItem(at: src, to: URL(fileURLWithPath: to))
            call.resolve()
        }
    }

    @objc func ensureLocal(_ call: CAPPluginCall) {
        let paths = call.getArray("paths", String.self) ?? []
        io.async {
            for p in paths { self.ensureDownloaded(URL(fileURLWithPath: p)) }
            call.resolve()
        }
    }

    // MARK: - FFmpeg

    private func jobStarted() {
        lock.lock(); running += 1; let first = running == 1; lock.unlock()
        guard first else { return }
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = true
            self.backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Emberline export") {
                UIApplication.shared.endBackgroundTask(self.backgroundTask)
                self.backgroundTask = .invalid
            }
        }
    }

    private func jobEnded() {
        lock.lock(); running -= 1; let last = running == 0; lock.unlock()
        guard last else { return }
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = false
            if self.backgroundTask != .invalid { UIApplication.shared.endBackgroundTask(self.backgroundTask); self.backgroundTask = .invalid }
        }
    }

    /** Input files of an FFmpeg command (after -i), so iCloud files can be fetched first. */
    private func inputFiles(_ args: [String]) -> [String] {
        var out: [String] = []
        for (i, a) in args.enumerated() where (a == "-i" || a == "-/filter_complex") && i + 1 < args.count {
            if args[i + 1].hasPrefix("/") { out.append(args[i + 1]) }
        }
        return out
    }

    @objc func ffmpeg(_ call: CAPPluginCall) {
        guard let args = call.getArray("args", String.self), let id = call.getString("id") else { return call.reject("args and id are required") }
        let cwd = call.getString("cwd")
        jobStarted()
        io.async {
            for p in self.inputFiles(args) { self.ensureDownloaded(URL(fileURLWithPath: p)) }
            // Exports refer to small files (color LUTs, overlay list) by name, relative to their job folder.
            if let cwd = cwd { self.fm.changeCurrentDirectoryPath(cwd) }
            let session = FFmpegKit.execute(withArgumentsAsync: args, withCompleteCallback: { session in
                guard let session = session else { return }
                let rc = session.getReturnCode()
                self.lock.lock()
                if self.sessions.removeValue(forKey: id) == nil { self.finishedEarly.insert(id) }
                self.lock.unlock()
                self.jobEnded()
                call.resolve([
                    "returnCode": Int(rc?.getValue() ?? -1),
                    "cancelled": ReturnCode.isCancel(rc),
                    "output": session.getOutput() ?? "",
                ])
            }, withLogCallback: nil, withStatisticsCallback: { stats in
                guard let stats = stats else { return }
                self.notifyListeners("ffmpegProgress", data: ["id": id, "time": stats.getTime() / 1000.0])
            })
            if let session = session {
                self.lock.lock()
                if self.finishedEarly.remove(id) == nil { self.sessions[id] = session }
                self.lock.unlock()
            }
        }
    }

    @objc func ffmpegCancel(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        lock.lock(); let session = sessions[id]; lock.unlock()
        session?.cancel()
        call.resolve()
    }

    @objc func ffprobe(_ call: CAPPluginCall) {
        guard let args = call.getArray("args", String.self) else { return call.reject("args are required") }
        io.async {
            for a in args where a.hasPrefix("/") { self.ensureDownloaded(URL(fileURLWithPath: a)) }
            FFprobeKit.execute(withArgumentsAsync: args, withCompleteCallback: { session in
                guard let session = session else { return }
                call.resolve([
                    "returnCode": Int(session.getReturnCode()?.getValue() ?? -1),
                    "output": session.getOutput() ?? "",
                ])
            })
        }
    }

    // MARK: - Web requests (made by the app, so sites that don't allow web pages still work)

    private func makeRequest(_ call: CAPPluginCall) -> URLRequest? {
        guard let s = call.getString("url"), let url = URL(string: s) else { call.reject("Bad web address"); return nil }
        var req = URLRequest(url: url)
        req.httpMethod = call.getString("method") ?? "GET"
        req.timeoutInterval = (call.getDouble("timeoutMs") ?? 120000) / 1000
        for (k, v) in call.getObject("headers") ?? [:] { if let v = v as? String { req.setValue(v, forHTTPHeaderField: k) } }
        return req
    }

    private func headerDict(_ r: HTTPURLResponse) -> [String: String] {
        var out: [String: String] = [:]
        for (k, v) in r.allHeaderFields { out[String(describing: k).lowercased()] = String(describing: v) }
        return out
    }

    @objc func request(_ call: CAPPluginCall) {
        guard var req = makeRequest(call) else { return }
        if let body = call.getString("body") { req.httpBody = Data(body.utf8) }
        URLSession.shared.dataTask(with: req) { data, resp, err in
            if let err = err { return call.reject(err.localizedDescription) }
            guard let r = resp as? HTTPURLResponse else { return call.reject("No response") }
            call.resolve(["status": r.statusCode, "headers": self.headerDict(r), "body": String(decoding: data ?? Data(), as: UTF8.self)])
        }.resume()
    }

    @objc func download(_ call: CAPPluginCall) {
        guard let req = makeRequest(call), let path = call.getString("path") else { return call.reject("url and path are required") }
        URLSession.shared.downloadTask(with: req) { tmp, resp, err in
            if let err = err { return call.reject(err.localizedDescription) }
            guard let r = resp as? HTTPURLResponse, let tmp = tmp else { return call.reject("No response") }
            if r.statusCode >= 400 { return call.resolve(["status": r.statusCode, "size": 0, "type": r.mimeType ?? ""]) }
            do {
                let dst = URL(fileURLWithPath: path)
                try self.fm.createDirectory(at: dst.deletingLastPathComponent(), withIntermediateDirectories: true)
                if self.fm.fileExists(atPath: path) { try self.fm.removeItem(at: dst) }
                try self.fm.moveItem(at: tmp, to: dst)
                let size = ((try? self.fm.attributesOfItem(atPath: path))?[.size] as? NSNumber)?.doubleValue ?? 0
                call.resolve(["status": r.statusCode, "size": size, "type": r.mimeType ?? ""])
            } catch { self.fail(call, error, path: path) }
        }.resume()
    }

    @objc func upload(_ call: CAPPluginCall) {
        guard let req = makeRequest(call), let path = call.getString("path") else { return call.reject("url and path are required") }
        URLSession.shared.uploadTask(with: req, fromFile: URL(fileURLWithPath: path)) { data, resp, err in
            if let err = err { return call.reject(err.localizedDescription) }
            guard let r = resp as? HTTPURLResponse else { return call.reject("No response") }
            call.resolve(["status": r.statusCode, "body": String(decoding: data ?? Data(), as: UTF8.self)])
        }.resume()
    }

    // MARK: - Pickers

    private func present(_ vc: UIViewController) {
        guard let host = bridge?.viewController else { return }
        if let pop = vc.popoverPresentationController {
            pop.sourceView = host.view
            pop.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY, width: 1, height: 1)
            pop.permittedArrowDirections = []
        }
        host.present(vc, animated: true)
    }

    /** Import: choose Photos or Files. Picked items are copied into a temporary folder. */
    @objc func pickMedia(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let sheet = UIAlertController(title: "Import", message: nil, preferredStyle: .actionSheet)
            sheet.addAction(UIAlertAction(title: "Photos & Videos", style: .default) { _ in self.showPhotos(call) })
            sheet.addAction(UIAlertAction(title: "Files", style: .default) { _ in self.showFiles(call, types: [.movie, .image, .audio], multiple: true, kind: "media") })
            sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in call.resolve(["paths": []]) })
            self.present(sheet)
        }
    }

    @objc func pickFile(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.showFiles(call, types: [.movie, .image, .audio], multiple: false, kind: "media") }
    }

    private func importDir() -> URL {
        let d = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("Import").appendingPathComponent(UUID().uuidString)
        try? fm.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    private func showPhotos(_ call: CAPPluginCall) {
        var config = PHPickerConfiguration()
        config.filter = .any(of: [.videos, .images])
        config.selectionLimit = 0
        config.preferredAssetRepresentationMode = .current // the original file, not a re-encoded copy
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        pickerCall = call
        present(picker)
    }

    private func showFiles(_ call: CAPPluginCall, types: [UTType], multiple: Bool, kind: String) {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: kind != "folder")
        picker.allowsMultipleSelection = multiple
        picker.delegate = self
        pickerCall = call
        pickerKind = kind
        present(picker)
    }

    @objc func pickFolder(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.showFiles(call, types: [.folder], multiple: false, kind: "folder") }
    }

    /** The folder you chose before (iCloud Drive › Emberline), with access turned back on. */
    @objc func restoreFolder(_ call: CAPPluginCall) {
        guard let data = UserDefaults.standard.data(forKey: Self.folderKey) else { return call.resolve(["path": NSNull()]) }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) else {
            return call.resolve(["path": NSNull()])
        }
        _ = url.startAccessingSecurityScopedResource()
        if stale, let fresh = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(fresh, forKey: Self.folderKey)
        }
        call.resolve(["path": url.path])
    }

    // MARK: - QR code (pairing with the PC)

    @objc func scanQR(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard DataScannerViewController.isSupported, DataScannerViewController.isAvailable else {
                return call.reject("This device can't scan codes here.", "UNAVAILABLE")
            }
            let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced, isHighlightingEnabled: true)
            scanner.delegate = self
            scanner.navigationItem.title = "Scan the code on your PC"
            scanner.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { _ in
                scanner.dismiss(animated: true)
                self.scanCall?.resolve(["code": NSNull()])
                self.scanCall = nil
            })
            let nav = UINavigationController(rootViewController: scanner)
            nav.modalPresentationStyle = .fullScreen
            self.scanCall = call
            self.bridge?.viewController?.present(nav, animated: true) { try? scanner.startScanning() }
        }
    }

    // MARK: - Sharing, links

    @objc func share(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else { return call.reject("path is required") }
        DispatchQueue.main.async {
            let vc = UIActivityViewController(activityItems: [URL(fileURLWithPath: path)], applicationActivities: nil)
            vc.completionWithItemsHandler = { _, _, _, _ in call.resolve() }
            self.present(vc)
        }
    }

    @objc func openURL(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s) else { return call.reject("Bad web address") }
        DispatchQueue.main.async { UIApplication.shared.open(url) { ok in call.resolve(["ok": ok]) } }
    }

    // MARK: - Keychain

    private func keychainQuery(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "Emberline", kSecAttrAccount as String: key]
    }

    @objc func keychainGet(_ call: CAPPluginCall) {
        var q = keychainQuery(call.getString("key") ?? "")
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        if SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data {
            call.resolve(["value": String(decoding: data, as: UTF8.self)])
        } else {
            call.resolve(["value": NSNull()])
        }
    }

    @objc func keychainSet(_ call: CAPPluginCall) {
        let q = keychainQuery(call.getString("key") ?? "")
        SecItemDelete(q as CFDictionary)
        if let value = call.getString("value") {
            var add = q
            add[kSecValueData as String] = Data(value.utf8)
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let status = SecItemAdd(add as CFDictionary, nil)
            if status != errSecSuccess { return call.reject("Couldn't save to the Keychain (\(status))") }
        }
        call.resolve()
    }
}

// MARK: - Picker delegates

extension EmberNativePlugin: PHPickerViewControllerDelegate {
    public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let call = pickerCall else { return }
        pickerCall = nil
        let dir = importDir()
        let group = DispatchGroup()
        var paths: [String] = []
        let pathLock = NSLock()
        for r in results {
            let p = r.itemProvider
            let type = p.hasItemConformingToTypeIdentifier(UTType.movie.identifier) ? UTType.movie : UTType.image
            group.enter()
            p.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                defer { group.leave() }
                guard let url = url else { return }
                let dst = dir.appendingPathComponent(url.lastPathComponent)
                if (try? FileManager.default.copyItem(at: url, to: dst)) != nil {
                    pathLock.lock(); paths.append(dst.path); pathLock.unlock()
                }
            }
        }
        group.notify(queue: .main) { call.resolve(["paths": paths]) }
    }
}

extension EmberNativePlugin: UIDocumentPickerDelegate {
    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pickerCall else { return }
        pickerCall = nil
        if pickerKind == "folder", let url = urls.first {
            _ = url.startAccessingSecurityScopedResource()
            if let data = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
                UserDefaults.standard.set(data, forKey: Self.folderKey)
            }
            return call.resolve(["path": url.path])
        }
        // asCopy: these are already this app's own copies.
        call.resolve(["paths": urls.map { $0.path }])
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard let call = pickerCall else { return }
        pickerCall = nil
        call.resolve(pickerKind == "folder" ? ["path": NSNull()] : ["paths": []])
    }
}

extension EmberNativePlugin: DataScannerViewControllerDelegate {
    public func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
        for item in addedItems {
            if case .barcode(let code) = item, let text = code.payloadStringValue, let call = scanCall {
                scanCall = nil
                dataScanner.stopScanning()
                dataScanner.dismiss(animated: true)
                call.resolve(["code": text])
                return
            }
        }
    }
}
