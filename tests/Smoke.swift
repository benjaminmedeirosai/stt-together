import WebKit
@main struct Smoke {
    @MainActor static func main() {
        let app=NSApplication.shared
        Task { @MainActor in
            let host=Host.shared
            let config=WKWebViewConfiguration()
            config.websiteDataStore = .default()
            config.preferences.inactiveSchedulingPolicy = .none
            let source="""
            localStorage.setItem("together.name","Smoke")
            localStorage.setItem("together.recordingDisclosure","1")
            window.onerror = m=>window.failure=String(m)
            window.onunhandledrejection = e=>window.failure=String(e.reason)
            """
            config.userContentController.addUserScript(WKUserScript(source:source,injectionTime:.atDocumentStart,forMainFrameOnly:true))
            let capture="""
            const connect = Peer.prototype.connect
            Peer.prototype.connect=function(...args) {
              return window.testChannel=connect.apply(this,args)
            }
            """
            config.userContentController.addUserScript(WKUserScript(source:capture,injectionTime:.atDocumentEnd,forMainFrameOnly:true))
            let browser=WKWebView(frame:.zero,configuration:config)
            var phase=0
            var result:Int32=1
            var last=""
            for _ in 0..<120 {
                try? await Task.sleep(for:.milliseconds(400))
                let js="window.failure || [document.title,document.querySelector('#status')?.textContent,document.querySelector('#connectionIssue')?.textContent,document.querySelector('#network')?.textContent].join(' ')"
                let client=try? await browser.evaluateJavaScript(js)
                let details=try? await host.view?.evaluateJavaScript(js)
                let state="\(phase) \(host.status) \(host.error) \(details ?? "") \(client ?? "")"
                if state != last {print(state);fflush(stdout);last=state}
                if !host.error.isEmpty {break}
                guard let snapshot=host.snapshot,host.status=="Online" else {continue}
                if phase==0 {
                    browser.load(URLRequest(url:URL(string:host.link)!))
                    phase=1
                } else if phase==1,let d=snapshot.pending.first,let code=d.code,
                          String(describing:client).replacingOccurrences(of:" ",with:"").contains(code) {
                    host.command("approve",d.id)
                    phase=2
                } else if phase==2,snapshot.connected.count==1,(client as? String)?.contains("Connected")==true {
                    if let wav=try? Data(contentsOf:URL(filePath:".build/synthetic.wav")),
                       let offset=wav.range(of:Data("data".utf8))?.upperBound {
                        let pcm=wav.dropFirst(offset+4).base64EncodedString()
                        let send="""
                        const samples=new Int16Array(Uint8Array.from(atob(pcm),c=>c.charCodeAt(0)).buffer)
                        for (let i=0;i+320<=samples.length;i+=320) {
                            const frame=new Int16Array(322)
                            frame[0]=-55
                            frame[1]=1
                            frame.set(samples.subarray(i,i+320),2)
                            testChannel.send(frame.buffer)
                            await new Promise(resolve=>setTimeout(resolve,20))
                        }
                        testChannel.send('mute')
                        """
                        do {
                            browser.callAsyncJavaScript(send,arguments:["pcm":pcm],in:nil,in:.page){result in if case .failure(let error)=result {print(error)} }
                            var passed=false
                            for _ in 0..<25 {
                                try? await Task.sleep(for:.milliseconds(400))
                                let text=try await browser.evaluateJavaScript("document.querySelector('#feed').textContent") as? String ?? ""
                                let files=try FileManager.default.contentsOfDirectory(at:host.records,includingPropertiesForKeys:nil)
                                if text.lowercased().contains("morning") && files.count>=3 {
                                    print("PASS captions and recordings",text)
                                    passed=true
                                    break
                                }
                            }
                            if !passed {print("No final transcript");break}
                        } catch {print(error);break}
                    }
                    browser.reload()
                    phase=3
                } else if phase==3 && snapshot.connected.isEmpty {
                    phase=4
                } else if phase==4,let d=snapshot.connected.first {
                    host.command("revoke",d.key)
                    phase=5
                } else if phase==5 && snapshot.connected.isEmpty && snapshot.trusted.isEmpty {
                    print("PASS approval, reload, revocation")
                    result=0
                    break
                }
            }
            host.stop {exit(result)}
        }
        app.run()
    }
}
