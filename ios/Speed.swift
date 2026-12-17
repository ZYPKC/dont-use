import SwiftUI
import CoreLocation

// Local ODbL extract. Unmarked roads are included to prevent snapping
// to an adjacent road just because it happens to have a known limit.
struct SpeedIndex {
    static let shared = SpeedIndex()
    private let data:Data?
    init(){
        data=Bundle.main.url(forResource:"KCSpeed",withExtension:"bin").flatMap{try? Data(contentsOf:$0,options:.mappedIfSafe)}
    }
    func limit(_ fix:CLLocation)->Int? {
        guard let data,fix.horizontalAccuracy>=0,fix.horizontalAccuracy<=15 else{return nil}
        let x=fix.coordinate.latitude*1e6,y=fix.coordinate.longitude*1e6
        guard (38520000...39650000).contains(x),(-95340000 ... -93820000).contains(y) else{return nil}
        let key=Int(floor(x/2500))*100000+Int(floor(y/2500))
        return data.withUnsafeBytes { (bytes:UnsafeRawBufferPointer)->Int? in
            func read(_ i:Int)->Int {Int(Int32(littleEndian:bytes.loadUnaligned(fromByteOffset:i,as:Int32.self)))}
            guard bytes.count>=4 else{return nil}
            var lo=0,hi=read(0)
            guard hi>0,4+hi*12<=bytes.count else{return nil}
            while lo<hi {
                let mid=(lo+hi)/2, k=4+mid*12
                if read(k)<key {lo=mid+1;continue}
                if read(k)>key {hi=mid;continue}
                let start=read(k+4),end=start+17*read(k+8)
                guard start>=4,end>=start,end<=bytes.count else{return nil}
                var best=Double.infinity,other=Double.infinity,value=0
                let scale=cos(fix.coordinate.latitude * .pi / 180)*0.11132
                for i in stride(from:start,to:end,by:17) {
                    let a=(Double(read(i))-x)*0.11132,b=(Double(read(i+4))-y)*scale
                    let da=(Double(read(i+8))-x)*0.11132-a,db=(Double(read(i+12))-y)*scale-b
                    let length=da*da+db*db
                    if length<0.01 {continue}
                    let t=min(1,max(0,-(a*da+b*db)/length))
                    let offset=hypot(a+t*da,b+t*db)
                    if offset>25 {continue}
                    if fix.course>=0 && fix.speed>3 {
                        let delta=atan2(db,da)-fix.course * .pi / 180
                        if abs(cos(delta))<0.84 {continue}
                    }
                    let candidate=Int(bytes[i+16])
                    if offset<best {
                        if candidate != value {other=best}
                        best=offset;value=candidate
                    } else if candidate != value {other=min(other,offset)}
                }
                guard best<=12,other-best>max(4,fix.horizontalAccuracy*0.6),value>0 else{return nil}
                return value
            }
            return nil
        }
    }
}

struct SpeedBadges:View {
    @State private var mph:Int?
    @State private var limit:Int?
    var body:some View {
        VStack(alignment:.leading,spacing:3){
            HStack(spacing:6) {
                VStack(spacing:0){
                    Text(mph.map{String($0)} ?? "—").font(.title2.bold()).monospacedDigit()
                    Text("MPH").font(.caption2.bold())
                }.frame(width:56,height:56).background(Color.plum,in:Circle()).foregroundStyle(.white)
                VStack(spacing:0){
                    Text("SPEED").font(.system(size:10,weight:.heavy))
                    Text("LIMIT").font(.system(size:10,weight:.heavy))
                    Text(limit.map{String($0)} ?? "—").font(.title2.bold()).monospacedDigit()
                }.frame(width:50,height:58).foregroundStyle(.black).background(.white,in:RoundedRectangle(cornerRadius:7))
                 .overlay(RoundedRectangle(cornerRadius:5).stroke(.black,lineWidth:1.5).padding(2))
            }
            Text("© OpenStreetMap").font(.system(size:10)).padding(3).background(.black.opacity(0.8),in:Capsule()).foregroundStyle(.white)
        }.task{
            let gps=CLLocationManager()
            gps.desiredAccuracy=kCLLocationAccuracyBestForNavigation
            gps.activityType = .automotiveNavigation
            gps.startUpdatingLocation()
            defer {gps.stopUpdatingLocation()}
            while !Task.isCancelled {
                if let fix=gps.location,abs(fix.timestamp.timeIntervalSinceNow)<3,fix.horizontalAccuracy>=0,fix.horizontalAccuracy<40 {
                    mph=fix.speed.isFinite && fix.speed>=0 && fix.speedAccuracy>=0 && fix.speedAccuracy<=3 ? Int((fix.speed*2.23693629).rounded()) : nil
                    limit=SpeedIndex.shared.limit(fix)
                } else {mph=nil;limit=nil}
                do {try await Task.sleep(for:.seconds(1))} catch {return}
            }
        }
    }
}
