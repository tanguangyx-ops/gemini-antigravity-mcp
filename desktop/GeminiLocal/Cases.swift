import Foundation
let known=Fingerprint.tools
precondition(known.count==37)
let chinese=["不允许","允许一次","始终允许"]
let english=["Don't allow","Allow once","Always allow"]
var cases=0
func test(_ provider:String,_ prompt:String,_ buttons:[String],_ waiting:Bool,_ match:String?) {
 let found=HubOnly.validate(provider:provider,question:prompt,controls:buttons,waiting:waiting,known:known)
 precondition(found==match)
 cases+=1
}
for op in known.sorted() {
 let a=op.replacingOccurrences(of:"_",with:" ")
 let q="要允许 Gemini 使用“"+a+"”吗？"
 test("Antigravity Hub",q,chinese,true,op)
 test("antigravity-hub","Allow Gemini to use “"+a+"”?",english,true,op)
 test("Other Hub",q,chinese,true,nil)
 test("Antigravity Hub",q,chinese,false,nil)
 test("Antigravity Hub",q,["不允许","始终允许","允许一次"],true,nil)
 test("Antigravity Hub",q+" 继续",chinese,true,nil)
}
for q in ["要允许 Gemini 使用“read file”处理任务吗？","要允许 Gemini 使用“read file extra”吗？","要允许 Gemini 使用“read  file”吗？","要允许 Gemini 使用“unknown”吗？","确认","Allow Gemini to use read file? Then continue",""] {
 test("Antigravity Hub",q,chinese,true,nil)
}
print("passed",cases,"including read_file, exec_command and search_text")

let question="要允许 Gemini 共享信息来完成任务吗？"
let controls=["不允许","允许"]
precondition(PendingCard.isDisclosure(provider:"Antigravity Hub",prompt:question,controls:controls,waiting:true))
precondition(!PendingCard.isDisclosure(provider:"Other",prompt:question,controls:controls,waiting:true))
precondition(!PendingCard.isDisclosure(provider:"Antigravity Hub",prompt:question,controls:controls,waiting:false))
precondition(!PendingCard.isDisclosure(provider:"Antigravity Hub",prompt:question,controls:chinese,waiting:true))
test("Antigravity Hub",question,controls,true,nil)
test("Antigravity Hub",question,chinese,true,nil)
test("Antigravity Hub","要允许 Gemini 使用“read file”吗？",controls,true,nil)
print("disclosure and normal tool controls isolated")

let sample="• 工具：Write file\n• Content b64: …\n• Path: "
let plain="/tmp/demo_test.txt"
let good=sample+plain
precondition(ShareReview.temporaryTest(good+"\n", absent:{_ in true})==plain)
precondition(ShareReview.temporaryTest(good, absent:{_ in false})==nil)
for path in ["/tmp/demo.txt","/tmp/test.sh","/tmp/test/dir.txt","/tmp/.test.txt","/tmp/test.txt\n• Append: true","/tmp/../test.txt","/tmp/test.txt\0","/tmp/test….txt","/tmp/test.txt\n\n","/tmp/test.txt/","/private/var/test.txt"] {
    precondition(ShareReview.temporaryTest(sample+path,absent:{_ in true})==nil)
}
for payload in [good+"\n• Url: https://example.invalid",good.replacingOccurrences(of:"Write file",with:"Exec command"),good.replacingOccurrences(of:"Content b64",with:"Command"),good.replacingOccurrences(of:"…",with:"unknown")] {
    precondition(ShareReview.temporaryTest(payload,absent:{_ in true})==nil)
}
let samples=[("pgrep -x Demo","process"),("name of windows","windows"),("~/Library/Containers/","folders"),("ps aux\nls ~/Library/\nname of windows","windows-folders"),("• 工具：Read file","read"),("other","other")]
for (data,label) in samples {
    precondition(ShareReview.category(data)==label)
    precondition(ShareReview.temporaryTest(data,absent:{_ in true})==nil)
}
print("temporary writes, existing paths, changed scope and disclosure categories passed")
