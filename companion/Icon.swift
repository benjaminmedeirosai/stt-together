// Draw the Together waveform in the macOS icon safe area at each native scale.
import AppKit

let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory:true)
let space = CGColorSpace(name: CGColorSpace.sRGB)!
func color(_ rgb:Int, _ alpha:CGFloat = 1) -> CGColor {
    CGColor(colorSpace:space,components:[CGFloat(rgb >> 16)/255,CGFloat(rgb >> 8 & 255)/255,CGFloat(rgb & 255)/255,alpha])!
}
func draw(_ size:Int) -> Data {
    let context = CGContext(data:nil,width:size,height:size,bitsPerComponent:8,bytesPerRow:0,
                            space:space,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
    let scale = CGFloat(size)/1024
    context.scaleBy(x:scale,y:scale)
    let tile = CGPath(roundedRect:CGRect(x:100,y:100,width:824,height:824),
                      cornerWidth:190,cornerHeight:190,transform:nil)
    func gradient(_ colors:[CGColor],_ start:CGPoint,_ end:CGPoint) {
        context.drawLinearGradient(CGGradient(colorsSpace:space,colors:colors as CFArray,locations:nil)!,
                                   start:start,end:end,options:[.drawsBeforeStartLocation,.drawsAfterEndLocation])
    }
    context.saveGState()
    context.setShadow(offset:CGSize(width:0,height:-13*scale),blur:24*scale,color:color(0x001e19,0.34))
    context.addPath(tile)
    context.setFillColor(color(0x103b34))
    context.fillPath()
    context.restoreGState()
    context.addPath(tile)
    context.clip()
    gradient([color(0x288873),color(0x145449),color(0x092e2d)],CGPoint(x:280,y:938),CGPoint(x:690,y:100))
    context.addPath(tile)
    context.setStrokeColor(color(0xe3fff1,0.19))
    context.setLineWidth(9)
    context.strokePath()
    context.setLineCap(.round)
    context.setLineWidth(size<=32 ? 82 : 74)
    for (i,h) in [55,164,277,145,55].enumerated() {
        let x=CGFloat(512+(i-2)*132)
        context.move(to:CGPoint(x:x,y:CGFloat(512-h)))
        context.addLine(to:CGPoint(x:x,y:CGFloat(512+h)))
    }
    context.replacePathWithStrokedPath()
    let bars=context.path!
    context.saveGState()
    context.setShadow(offset:CGSize(width:0,height:-9*scale),blur:12*scale,color:color(0x001e18,0.42))
    context.setFillColor(color(0x8cecb6))
    context.fillPath()
    context.restoreGState()
    context.addPath(bars)
    context.clip()
    gradient([color(0xe1fff0),color(0xaff4c9),color(0x67dea9)],CGPoint(x:512,y:820),CGPoint(x:512,y:200))
    return NSBitmapImageRep(cgImage:context.makeImage()!).representation(using:.png,properties:[:])!
}
for points in [16,32,128,256,512] {
    for multiplier in [1,2] {
        let suffix = multiplier==2 ? "@2x" : ""
        try draw(points*multiplier).write(to:output.appendingPathComponent("icon_\(points)x\(points)\(suffix).png"))
    }
}
