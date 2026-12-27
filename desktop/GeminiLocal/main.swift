import AppKit
import ApplicationServices
import Foundation

let argv=CommandLine.arguments
let service=LocalConnector()
let diagnostic=argv.contains("--check")
let observer=SingleSession(checkOnly:diagnostic)
if diagnostic {
    print("match",service.matches(),"unfrozen",service.available(),"ax",AXIsProcessTrusted())
    observer.tick()
    exit(0)
}
guard argv.count==2, argv[1]=="--gemini",service.matches(),observer.lock() else{exit(0)}
guard AXIsProcessTrusted() else {observer.report("access-required",force:true);exit(2)}
let targets=NSRunningApplication.runningApplications(withBundleIdentifier:"com.google.GeminiMacOS").filter{!$0.isTerminated && $0.bundleURL?.path=="/Applications/Gemini.app"}
guard targets.count==1, let gemini=targets.first else {exit(0)}
while !gemini.isTerminated {
    let keep=autoreleasepool { observer.tick() }
    if !keep {break}
    RunLoop.current.run(until:Date(timeIntervalSinceNow:1.15))
}
