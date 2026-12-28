import AppKit
import Foundation

struct DesktopTicket: Decodable {
    let ticket: String
}

@MainActor
func openDashboard() throws -> Bool {
    guard let directory = Bundle.main.object(forInfoDictionaryKey: "DashboardDataDirectory") as? String,
          directory.hasPrefix("/"),
          let port = Bundle.main.object(forInfoDictionaryKey: "DashboardPort") as? Int,
          (1...65_535).contains(port) else { return false }

    let socket = URL(fileURLWithPath: directory).appendingPathComponent("login-\(port).sock")
    let request = Process()
    let response = Pipe()
    request.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    request.arguments = ["-q", "--silent", "--fail", "--max-time", "3", "--noproxy", "*",
                         "--unix-socket", socket.path, "--request", "POST", "http://localhost/"]
    request.standardOutput = response
    try request.run()
    let data = response.fileHandleForReading.readDataToEndOfFile()
    request.waitUntilExit()
    guard request.terminationStatus == 0 else { return false }

    let ticket = try JSONDecoder().decode(DesktopTicket.self, from: data).ticket
    guard ticket.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil else { return false }
    var destination = URLComponents()
    destination.scheme = "http"
    destination.host = "127.0.0.1"
    destination.port = port
    destination.path = "/"
    destination.fragment = "desktop-login=\(ticket)"
    return destination.url.map { NSWorkspace.shared.open($0) } ?? false
}

@main
struct DashboardLauncher {
    @MainActor
    static func main() {
        if (try? openDashboard()) == true { return }
        NSApplication.shared.setActivationPolicy(.accessory)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "无法打开事项工作台"
        alert.informativeText = "请确认工作台服务已启动，再从桌面打开。"
        alert.runModal()
        exit(1)
    }
}
