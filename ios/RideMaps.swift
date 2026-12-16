import SwiftUI
import MapKit

struct RideLine:Decodable {
    let geometry:[[[Double]]]
    var legs:[[CLLocationCoordinate2D]] {
        geometry.map { leg in
            leg.compactMap { point -> CLLocationCoordinate2D? in
                guard point.count==2 else { return nil }
                let coordinate=CLLocationCoordinate2D(latitude:point[0],longitude:point[1])
                return CLLocationCoordinate2DIsValid(coordinate) ? coordinate : nil
            }
        }
    }
}

struct NavigationRide:View {
    @EnvironmentObject var store:DispatchStore
    let trip:Pickup
    @AppStorage("activeRideStop") private var savedStop=""
    @State private var ending=false
    private var collecting:Bool {trip.status=="on the way"}
    private var index:Int {
        guard !collecting,savedStop.hasPrefix(trip.id+":") else{return 0}
        return max(0,min(trip.stops.count,Int(savedStop.dropFirst(trip.id.count+1)) ?? 0))
    }
    private var target:String {collecting ? trip.from : (trip.stops+[trip.to])[index]}
    var body:some View {
        RideMap(trip:trip,navigating:true,stop:index)
            .frame(maxWidth:.infinity,maxHeight:.infinity)
            .safeAreaInset(edge:.bottom,spacing:0){
                VStack(alignment:.leading,spacing:12) {
                    HStack {
                        Text(trip.name).font(.title2.bold()).lineLimit(1)
                        Spacer()
                        Text(collecting ? trip.date.formatted(date:.omitted,time:.shortened) : index<trip.stops.count ? "Stop \(index+1)" : "Drop-off")
                            .font(.subheadline.bold()).foregroundStyle(Color.brandGold)
                    }
                    Text(target.replacingOccurrences(of:", United States",with:"")).font(.subheadline).lineLimit(2).foregroundStyle(.secondary)
                    Button {
                        if collecting {Task{await store.call("status",["trip":trip.id,"status":"arrived"])}}
                        else if index<trip.stops.count {savedStop=trip.id+":"+String(index+1)}
                        else {ending=true}
                    } label:{
                        Text(collecting ? "Arrived" : index<trip.stops.count ? "Next destination" : "End Ride")
                            .font(.headline).frame(maxWidth:.infinity).padding(.vertical,8)
                    }.buttonStyle(.borderedProminent).foregroundStyle(Color.plum)
                }.padding(20).background(Color.plum)
            }
            .navigationTitle(collecting ? "En Route" : "In ride")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.hidden,for:.tabBar)
            .confirmationDialog("Complete the ride and disconnect passengers?",isPresented:$ending,titleVisibility:.visible) {
                Button("End Ride",role:.destructive){
                    guard let session=store.snapshot?.epoch else{return}
                    Task {await store.endRide(trip.id,session:session)}
                }
            }
    }
}
struct RouteDrawing:View {
    let line:RideLine
    var body:some View {
        let legs=line.legs
        let points=legs.flatMap{$0}
        Map(interactionModes:[.pan,.zoom]) {
            MapPolyline(coordinates:points).stroke(Color.black.opacity(0.5),lineWidth:8)
            MapPolyline(coordinates:points).stroke(Color.brandGold,lineWidth:5)
            if let a=points.first {Marker("Pickup",systemImage:"figure.wave",coordinate:a).tint(.green)}
            ForEach(Array(legs.indices.dropLast()),id:\.self){i in
                if let stop=legs[i].last {Marker("Stop \(i+1)",coordinate:stop).tint(.indigo)}
            }
            if let b=points.last {Marker("Drop-off",systemImage:"flag.checkered",coordinate:b).tint(.red)}
        }.mapStyle(.standard(elevation:.flat,pointsOfInterest:.excludingAll))
         .mapControls {MapCompass()}
    }
}
struct RideMap:View {
    @EnvironmentObject var store:DispatchStore
    let trip:Pickup
    var navigating=false
    var stop=0
    @State private var line:RideLine?
    @State private var error=""
    @State private var retry=0
    var body:some View {
        ZStack {
            Color.panel
            if let line {
                if navigating {
                    let destinations=line.legs.compactMap{$0.last}
                    if trip.status=="on the way",let start=line.legs.first?.first {
                        RoadGuidance(target:start,label:"Pickup",overview:line).id("pickup"+trip.id)
                    } else if destinations.indices.contains(stop) {
                        RoadGuidance(target:destinations[stop],label:stop<trip.stops.count ? "Stop \(stop+1)" : "Drop-off")
                            .id(trip.id+String(stop))
                    }
                } else {RouteDrawing(line:line)}
            } else if !error.isEmpty {
                VStack(spacing:12){
                    Text(error).font(.callout).multilineTextAlignment(.center)
                    Button("Retry route"){retry+=1}.buttonStyle(.bordered)
                }.padding()
            } else {ProgressView("Loading route…")}
        }
        .task(id:trip.id+String(retry)){
            error="";line=nil
            do {
                try await Task.sleep(for:.milliseconds(180))
                let result=try await store.dispatchRequest("rideRoute",["trip":trip.id],as:RideLine.self)
                guard !Task.isCancelled else{return}
                guard result.legs.count==trip.stops.count+1,result.legs.allSatisfy({$0.count>=2}) else {
                    error="Route unavailable.";return
                }
                line=result
            } catch {if !Task.isCancelled {self.error=error.localizedDescription}}
        }
    }
}
struct RoadGuidance:View {
    let target:CLLocationCoordinate2D
    let label:String
    var overview:RideLine?=nil
    @State private var nearPickup=false
    @State private var route:MKRoute?
    @State private var notice=""
    @State private var camera:MapCameraPosition = .userLocation(followsHeading:true,fallback:.automatic)
    @State private var stepIndex=0
    @State private var distance=0.0
    private var turns:[MKRoute.Step] {route?.steps.filter{!$0.instructions.isEmpty && $0.polyline.pointCount>1} ?? []}
    var body:some View {
        Group {
        if nearPickup,let overview {
            RouteDrawing(line:overview)
        } else {
        Map(position:$camera) {
            UserAnnotation()
            Marker(label,coordinate:target).tint(.red)
            if let route {MapPolyline(route.polyline).stroke(Color.brandGold,lineWidth:6)}
        }.mapStyle(.standard(elevation:.realistic,pointsOfInterest:.excludingAll))
         .mapControls {MapUserLocationButton();MapCompass()}
        }
        }
         .safeAreaInset(edge:.top,spacing:0){
            VStack(alignment:.leading,spacing:3){
                if !notice.isEmpty {Text(notice).font(.callout)}
                else if turns.indices.contains(stepIndex) {
                    Text(label+" · "+MKDistanceFormatter().string(fromDistance:distance)).font(.caption.bold()).foregroundStyle(Color.brandGold)
                    Text(turns[stepIndex].instructions).font(.headline)
                } else {Text(label).font(.headline)}
            }.frame(maxWidth:.infinity,alignment:.leading).padding(14).background(Color.plum)
         }
         .task { await follow() }
    }
    // Compare the current GPS fix to the segments of each route step.
    private func closest(_ fix:CLLocation)->(index:Int,offset:Double,remaining:Double)? {
        let p=MKMapPoint(fix.coordinate)
        var best:(index:Int,offset:Double,remaining:Double)?
        for (index,turn) in turns.enumerated() {
            let line=turn.polyline, pts=line.points()
            var remaining=0.0
            for i in stride(from:line.pointCount-1,through:1,by:-1) {
                let a=pts[i-1],b=pts[i],dx=b.x-a.x,dy=b.y-a.y
                let length=dx*dx+dy*dy
                if length==0 {continue}
                let part=min(1,max(0,((p.x-a.x)*dx+(p.y-a.y)*dy)/length))
                let nearest=MKMapPoint(x:a.x+part*dx,y:a.y+part*dy)
                let offset=p.distance(to:nearest)
                if offset < (best?.offset ?? .infinity) {best=(index,offset,remaining+nearest.distance(to:b))}
                remaining+=a.distance(to:b)
            }
        }
        return best
    }
    @MainActor private func follow() async {
        let gps=CLLocationManager()
        gps.activityType = .automotiveNavigation
        gps.desiredAccuracy=kCLLocationAccuracyBestForNavigation
        if gps.authorizationStatus == .notDetermined {gps.requestWhenInUseAuthorization()}
        gps.startUpdatingLocation()
        defer {gps.stopUpdatingLocation()}
        var lastRequest=Date.distantPast
        while !Task.isCancelled {
            if let fix=gps.location,fix.horizontalAccuracy>=0,fix.horizontalAccuracy<65,abs(fix.timestamp.timeIntervalSinceNow)<12 {
                let match=closest(fix)
                if fix.distance(from:CLLocation(latitude:target.latitude,longitude:target.longitude))<25 {
                    nearPickup=overview != nil
                    notice=nearPickup ? "At pickup · Ride overview" : "Near "+label
                } else if let match,match.offset<55 {
                    nearPickup=false;notice="";stepIndex=match.index;distance=match.remaining
                } else if Date().timeIntervalSince(lastRequest)>12 {
                    nearPickup=false;notice=route==nil ? "Finding route…" : "Updating route…"
                    lastRequest=Date()
                    let request=MKDirections.Request()
                    request.source=MKMapItem(placemark:MKPlacemark(coordinate:fix.coordinate))
                    request.destination=MKMapItem(placemark:MKPlacemark(coordinate:target))
                    request.transportType = .automobile
                    do {
                        route=try await MKDirections(request:request).calculate().routes.first
                        if route==nil {notice="Directions unavailable. Retrying…"}
                    } catch {notice="Directions unavailable. Retrying…"}
                } else if route != nil {notice="Checking route…"}
            } else {nearPickup=false;notice=gps.authorizationStatus == .denied ? "Enable Location in Settings." : "Waiting for GPS…"}
            do {try await Task.sleep(for:.seconds(1))} catch {return}
        }
    }
}
