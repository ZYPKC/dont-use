import SwiftUI
import CoreLocation

struct SpeedBadges:View {
    @State private var mph:Int?
    var body:some View {
        VStack(spacing:0){
            Text(mph.map{String($0)} ?? "—").font(.title2.bold()).monospacedDigit()
            Text("MPH").font(.caption2.bold())
        }.frame(width:56,height:56).background(Color.plum,in:Circle()).foregroundStyle(.white).task{
            let gps=CLLocationManager()
            gps.desiredAccuracy=kCLLocationAccuracyBestForNavigation
            gps.activityType = .automotiveNavigation
            gps.startUpdatingLocation()
            defer {gps.stopUpdatingLocation()}
            while !Task.isCancelled {
                if let fix=gps.location,abs(fix.timestamp.timeIntervalSinceNow)<3,fix.horizontalAccuracy>=0,fix.horizontalAccuracy<40 {
                    mph=fix.speed.isFinite && fix.speed>=0 && fix.speedAccuracy>=0 && fix.speedAccuracy<=3 ? Int((fix.speed*2.23693629).rounded()) : nil
                } else {mph=nil}
                do {try await Task.sleep(for:.seconds(1))} catch {return}
            }
        }
    }
}
