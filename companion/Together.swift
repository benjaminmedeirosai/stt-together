import SwiftUI
import WebKit
import ServiceManagement

struct Device: Codable, Identifiable {
    let key: String
    var name: String
    var id: String { connection ?? key }
    let connection: String?
    let code: String?
    let mic: Bool?
    let details: [String]?
    let address, transport: String?
    let seen: Double?
    var summary: String {
        guard let details else {return "Device details unavailable"}
        return details.prefix(3).joined(separator:" · ")
    }
    enum CodingKeys: String, CodingKey { case key, name, connection = "id", code, mic, details, address, transport, seen }
}
struct Snapshot: Decodable {
    let room, status: String
    let pending, connected, trusted, rejected: [Device]
    let negotiating: Int
    let lastEvent: String
}

@MainActor final class Host: NSObject, ObservableObject, WKScriptMessageHandler, WKNavigationDelegate {
    static let shared = Host()
    @Published var status = "Starting"
    @Published var speech = "Checking"
    @Published var snapshot: Snapshot?
    @Published var running = false
    @Published var error = ""
    @Published var preview = ""
    @Published var saving = false
    @Published var published = false
    var link: String { (published ? "https://benjaminmedeirosai.github.io/stt-together/" : preview) + "#" + (snapshot?.room ?? "") }
    #if SMOKE
    let home = URL.temporaryDirectory.appending(path:UUID().uuidString)
    #else
    let home = URL.applicationSupportDirectory.appending(path:"Together")
    #endif
    var records: URL { home.appending(path:"Recordings") }
    var config: URL { home.appending(path:"host.json") }
    var settings: [String:Any] = ["trusted":[]]
    var backend: Process?
    var view: WKWebView?
    var library: NSWindow?
    var address = ""
    #if SMOKE
    let resources = URL.currentDirectory().appending(path:"Together.app/Contents/Resources")
    #else
    let resources = Bundle.main.resourceURL!
    #endif
    var generation = UUID()

    override init() {
        super.init()
        do {
            try FileManager.default.createDirectory(at: home, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
            if FileManager.default.fileExists(atPath:config.path) {
                guard let saved=try JSONSerialization.jsonObject(with:Data(contentsOf:config)) as? [String:Any],
                      saved["trusted"] is [[String:Any]] else {throw CocoaError(.fileReadCorruptFile)}
                settings=saved
            }
            start()
        } catch { self.error=error.localizedDescription }
    }
    func persist(){
        do {
            let data=try JSONSerialization.data(withJSONObject:settings)
            try data.write(to:config, options:.atomic)
            try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:config.path)
        } catch { self.error="Cannot save room settings. "+error.localizedDescription }
    }
    func start(){
        guard !running else {return}
        running=true
        error=""
        status="Starting"
        speech="Checking"
        let token=UUID()
        generation=token
        let task=Process(), pipe=Pipe()
        task.executableURL=resources.appending(path:".build/speech")
        task.standardOutput=pipe
        task.terminationHandler={ p in
            DispatchQueue.main.async {
                guard self.generation==token else {return}
                guard p.terminationStatus==0 else {
                    self.speech="Unavailable"
                    self.status="Offline"
                    self.error="Apple Speech needs the English (US) model."
                    self.running=false
                    return
                }
                self.speech="Ready · en-US"
                self.serve()
            }
        }
        do { try task.run() } catch { self.error=error.localizedDescription;running=false }
    }
    func serve(){
        let p=Process(), out=Pipe()
        p.executableURL=URL(fileURLWithPath:"/opt/homebrew/bin/python3")
        p.arguments=["-B",resources.appending(path:"backend/server.py").path,"--port","0","--companion"]
        p.environment=ProcessInfo.processInfo.environment.merging(["TOGETHER_RECORDINGS":records.path]){_,b in b}
        p.standardOutput=out
        backend=p
        p.terminationHandler={ task in
            DispatchQueue.main.async {
                if self.backend===task {
                    self.error="Local speech service stopped. Start hosting again."
                    self.finish()
                }
            }
        }
        do { try p.run() } catch { self.error=error.localizedDescription;finish();return }
        DispatchQueue.global().async {
            let line=String(decoding:out.fileHandleForReading.availableData,as:UTF8.self)
            DispatchQueue.main.async {
                guard self.backend===p else {return}
                let urls=line.split(whereSeparator:{$0.isWhitespace}).map(String.init)
                guard urls.count==2 else {self.error="Cannot start local service";self.finish();return}
                self.address=urls[0]
                self.preview=urls[1]
                self.load()
            }
        }
    }
    func load(){
        let conf=WKWebViewConfiguration()
        conf.preferences.inactiveSchedulingPolicy = .none
        conf.websiteDataStore = .nonPersistent()
        let bridge=conf.userContentController
        bridge.add(self,name:"host")
        let json=String(decoding:try! JSONSerialization.data(withJSONObject:settings),as:UTF8.self)
        bridge.addUserScript(WKUserScript(source:"window.togetherHost=\(json); window.addEventListener('error',e=>webkit.messageHandlers.host.postMessage({error:e.message||'Script error'})); window.addEventListener('unhandledrejection',e=>webkit.messageHandlers.host.postMessage({error:String(e.reason)}));",injectionTime:.atDocumentStart,forMainFrameOnly:true))
        let web=WKWebView(frame:NSRect(x:0,y:0,width:1080,height:720),configuration:conf)
        view=web
        web.navigationDelegate=self
        web.load(URLRequest(url:URL(string:address)!))
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void){
        decisionHandler(action.request.url?.absoluteString==address ? .allow : .cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView){
        guard webView===view && running else{return}
        status="Restoring"
        library?.close();library=nil
        load()
    }
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage){
        guard message.webView===view, message.frameInfo.isMainFrame, let body=message.body as? [String:Any] else{return}
        if let failure=body["error"] as? String {error=failure;return}
        if let key=body["privateKey"], let room=body["room"] as? String {
            settings["privateKey"]=key
            settings["room"]=room
            persist()
            return
        }
        do {
            let state=try JSONDecoder().decode(Snapshot.self,from:JSONSerialization.data(withJSONObject:body))
            if state.pending.count > (snapshot?.pending.count ?? 0) {NSApp.requestUserAttention(.informationalRequest)}
            snapshot=state
            status=state.status
            var changed=false
            for list in ["trusted","rejected"] {
                if let entries=body[list] as? NSArray, !entries.isEqual(settings[list]) {
                    settings[list]=entries
                    changed=true
                }
            }
            if changed {persist()}
        } catch {self.error=error.localizedDescription}
    }
    func command(_ action:String,_ id:String=""){
        view?.callAsyncJavaScript("return await window.hostCommand(action,id)",arguments:["action":action,"id":id],in:nil,in:.page){ result in
            if case .failure(let error)=result { self.error=error.localizedDescription }
        }
    }
    func history(){
        guard let view else{return}
        if library==nil {
            let window=NSWindow(contentRect:view.bounds,styleMask:[.titled,.closable,.resizable,.miniaturizable],backing:.buffered,defer:false)
            window.title="Together · Recording history"
            window.isReleasedWhenClosed=false
            window.contentView=view
            window.center()
            library=window
        }
        command("history")
        library?.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }
    func stop(newRoom:Bool=false, done:(()->Void)?=nil){
        guard !saving else{return}
        saving=true
        status="Stopping"
        let token=generation
        let complete={
            guard token==self.generation else{return}
            self.finish()
            if newRoom {
                self.settings.removeValue(forKey:"room")
                self.persist()
                self.start()
            }
            done?()
        }
        guard let view else {complete();return}
        view.callAsyncJavaScript("await window.hostCommand?.('stop','')",arguments:[:],in:nil,in:.page){ _ in complete() }
        DispatchQueue.main.asyncAfter(deadline:.now()+25){complete()}
    }
    func finish(){
        generation=UUID()
        library?.close();library=nil
        view?.configuration.userContentController.removeScriptMessageHandler(forName:"host")
        view=nil
        let p=backend
        backend=nil
        if p?.isRunning==true {p?.terminate()}
        running=false
        saving=false
        snapshot=nil
        status="Offline"
    }
    func open(){ if let url=URL(string:link){NSWorkspace.shared.open(url)} }
    func copyLink(){NSPasteboard.general.clearContents();NSPasteboard.general.setString(link,forType:.string)}
}

struct ClientDetails: View {
    let device: Device
    var body:some View {
        VStack(alignment:.leading,spacing:7){
            Text(device.summary).font(.headline)
            LabeledContent("WebRTC address",value:device.address ?? "Unavailable")
            if let transport=device.transport, !transport.isEmpty {
                LabeledContent("Connection",value:transport)
            }
            LabeledContent("Browser key",value:String(device.key.suffix(12)))
            if let info=device.details,info.count==6 {
                LabeledContent("Language",value:info[3])
                LabeledContent("Browser storage",value:info[5])
                Text(info[4]).font(.caption).foregroundStyle(.secondary)
            }
            if let seen=device.seen {
                Text(Date(timeIntervalSince1970:seen/1000).formatted()).font(.caption)
            }
            Text("Device details are self-reported. The network address may be hidden or belong to a relay.").font(.caption).foregroundStyle(.secondary)
        }.textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
    }
}

struct ApprovalSheet: View {
    @ObservedObject var host: Host
    let device: Device
    @Environment(\.dismiss) var dismiss
    var body: some View {
        VStack(spacing:16){
            Image(systemName:"person.badge.plus").font(.largeTitle).foregroundStyle(.teal)
            Text(device.name+" wants to join").font(.title2.bold()).lineLimit(2)
            Text("Approve only if the code matches their screen.").foregroundStyle(.secondary)
            Text(String((device.code ?? "").prefix(3))+" "+String((device.code ?? "").suffix(3)))
                .font(.system(size:40,weight:.semibold,design:.monospaced))
                .frame(maxWidth:.infinity).padding(.vertical,12).background(.teal.opacity(0.12),in:RoundedRectangle(cornerRadius:14))
            ClientDetails(device:device)
            HStack {
                Button("Later"){dismiss()}.keyboardShortcut(.cancelAction)
                Spacer()
                Button("Reject",role:.destructive){host.command("reject",device.id)}
                Button("Approve"){host.command("approve",device.id)}.buttonStyle(.borderedProminent)
            }.controlSize(.large)
        }.padding(26).frame(width:440)
    }
}

struct Dashboard: View {
    @ObservedObject var host: Host
    @State var request: Device?
    @State var diagnostics=false
    @State var confirm=false
    @State var copied=false
    @State var login=SMAppService.mainApp.status == .enabled
    func card(_ room:Snapshot)->some View {
                GroupBox {
                    VStack(alignment:.leading,spacing:12){
                        HStack {
                            Text("Room "+room.room).font(.title2.monospaced())
                            Spacer()
                            Button("New Room…"){confirm=true}
                        }
                        HStack {
                            Button("Open Room ↗"){host.open()}.buttonStyle(.borderedProminent)
                            Button(copied ? "Copied" : "Copy Link"){
                                host.copyLink();copied=true
                                DispatchQueue.main.asyncAfter(deadline:.now()+2){copied=false}
                            }
                            Spacer()
                            Picker("Client",selection:$host.published){
                                Text("Local preview").tag(false)
                                Text("GitHub Pages").tag(true)
                            }.labelsHidden().frame(width:145)
                        }
                        Text(host.published ? "Requires the new client to be published on GitHub Pages." : "Preview works on this Mac only. Phone invites require publishing.").font(.callout).foregroundStyle(.secondary)
                    }.padding(8)
                }
    }
    func devices(_ room:Snapshot)->some View {
        List {
            if !room.pending.isEmpty {
                Section("Join requests · \(room.pending.count)"){
                    ForEach(room.pending){ d in
                        HStack {
                            VStack(alignment:.leading){
                                Text(d.name).bold()
                                Text(d.summary).font(.caption)
                            }
                            Spacer()
                            Button("Review"){request=d}
                        }
                    }
                }
            }
            Section("Connected · \(room.connected.count)"){
                if room.connected.isEmpty {Text("Open the room in a browser to join.").foregroundStyle(.secondary)}
                ForEach(room.connected){ d in
                    DisclosureGroup {
                        ClientDetails(device:d)
                    } label: {
                        HStack {
                            Label(d.name,systemImage:d.mic==true ? "mic.fill":"mic.slash")
                            Spacer()
                            Text(d.address ?? "Unavailable").foregroundStyle(.secondary)
                            Button("Disconnect"){host.command("disconnect",d.id)}
                        }
                    }
                }
            }
            Section("Trusted browsers · \(room.trusted.count)"){
                if room.trusted.isEmpty {Text("Approved browsers appear here.").foregroundStyle(.secondary)}
                ForEach(room.trusted){ d in
                    DisclosureGroup {
                        ClientDetails(device:d)
                    } label: {
                        HStack {
                            Text(d.name)
                            Spacer()
                            Text(d.key.suffix(8)).monospaced().foregroundStyle(.secondary)
                            Button("Revoke",role:.destructive){host.command("revoke",d.key)}
                        }
                    }
                }
            }
            Section("Rejected browsers · \(room.rejected.count)"){
                if room.rejected.isEmpty {Text("No rejected browsers.").foregroundStyle(.secondary)}
                ForEach(room.rejected){ d in
                    DisclosureGroup {
                        ClientDetails(device:d)
                        Text("Undo lets this browser request approval again.").font(.caption)
                    } label: {
                        HStack {
                            Text(d.name)
                            Spacer()
                            Text(d.key.suffix(8)).monospaced().foregroundStyle(.secondary)
                            Button("Undo rejection"){host.command("undo",d.key)}
                        }
                    }
                }
            }
        }.listStyle(.inset).buttonStyle(.bordered).clipShape(RoundedRectangle(cornerRadius:10))
    }
    var diagnosticPanel:some View {
        VStack(alignment:.leading,spacing:12){
            Text("Connection diagnostics").font(.title2.bold())
            LabeledContent("Local service",value:host.running && !host.preview.isEmpty ? "Running":"Offline")
            LabeledContent("Apple Speech",value:host.speech)
            LabeledContent("PeerJS signaling",value:host.status)
            if let room=host.snapshot {
                LabeledContent("Room code",value:room.room)
                LabeledContent("WebRTC handshakes",value:String(room.negotiating))
                LabeledContent("Awaiting approval",value:String(room.pending.count))
                LabeledContent("Approved connections",value:String(room.connected.count))
                Divider()
                Text(room.lastEvent).foregroundStyle(.secondary)
            }
            if !host.error.isEmpty {Text(host.error).foregroundStyle(.red)}
            Button("Close"){diagnostics=false}.keyboardShortcut(.cancelAction)
        }.padding(22).frame(width:380).textSelection(.enabled)
    }
    var body: some View {
        VStack(alignment:.leading,spacing:18){
            HStack {
                Label("Together",systemImage:"waveform").font(.title.bold())
                Spacer()
                Circle().fill(host.status=="Online" ? Color.green : Color.orange).frame(width:9,height:9)
                Button(host.status+" · Diagnostics"){diagnostics.toggle()}
                    .popover(isPresented:$diagnostics){diagnosticPanel}
            }
            HStack {
                Label("Apple Speech",systemImage:"mic")
                Spacer()
                Text(host.speech).foregroundStyle(.secondary)
            }
            if !host.error.isEmpty {Text(host.error).foregroundStyle(.red).textSelection(.enabled)}
            if let room=host.snapshot {
                card(room)
                devices(room)
                HStack {
                    Button("Recording History"){host.history()}
                    Button("New Conversation"){host.command("conversation")}
                    Spacer()
                    Button("Show Files"){NSWorkspace.shared.open(host.records)}
                }
            } else {Spacer()}
            Divider()
            HStack {
                Toggle("Launch at login",isOn:$login).onChange(of:login){_,value in
                    do {
                        if value {try SMAppService.mainApp.register()}
                        else {try SMAppService.mainApp.unregister()}
                    } catch {host.error=error.localizedDescription; login=SMAppService.mainApp.status == .enabled}
                }
                Spacer()
                Button(host.running ? "Stop Hosting":"Start Hosting"){if host.running {host.stop()} else {host.start()}}
            }
        }.padding(24).frame(minWidth:540,minHeight:620).disabled(host.saving)
        .sheet(item:$request){ device in ApprovalSheet(host:host,device:device) }
        .onChange(of:host.snapshot?.pending.map(\.id) ?? [],initial:true){ previous,ids in
            if let current=request, ids.contains(current.id) {return}
            request=host.snapshot?.pending.first(where:{!previous.contains($0.id)}) ?? host.snapshot?.pending.first
        }
        .confirmationDialog("Disconnect everyone and replace the room link? Trusted browsers will stay approved.",isPresented:$confirm){
            Button("Create New Room",role:.destructive){host.stop(newRoom:true)}
        }
    }
}
class Delegate:NSObject,NSApplicationDelegate {
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        let host=Host.shared
        if !host.running {return .terminateNow}
        if host.saving {return .terminateCancel}
        host.stop {sender.reply(toApplicationShouldTerminate:true)}
        return .terminateLater
    }
}
#if !SMOKE
@main struct Together:App {
    @NSApplicationDelegateAdaptor(Delegate.self) var delegate
    @StateObject var host=Host.shared
    @Environment(\.openWindow) var openWindow
    var body:some Scene {
        Window("Together",id:"main"){Dashboard(host:host)}.defaultSize(width:570,height:680)
        MenuBarExtra {
            Text("Together · "+host.status)
            Button("Manage Together"){openWindow(id:"main");NSApp.activate()}
            Button("Open Room"){host.open()}.disabled(host.snapshot==nil)
            Button("Recording History"){host.history()}.disabled(host.snapshot==nil)
            Divider()
            Button("Quit Together"){NSApp.terminate(nil)}
        } label: {Image(systemName:(host.snapshot?.pending.isEmpty ?? true) ? "waveform":"person.badge.plus")}
    }
}
#endif
