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

struct PickupCountdown:View {
    let arrival:Double
    let pickup:Double
    var body:some View {
        TimelineView(.periodic(from:.now,by:1)){context in
            let elapsed=context.date.timeIntervalSince1970-max(pickup,arrival)/1000
            let seconds=Int(ceil(max(0,elapsed<0 ? -elapsed : elapsed<300 ? 300-elapsed : 900-elapsed)))
            let title=elapsed<0 ? "Pickup in" : elapsed<300 ? "Free wait" : "Wait left"
            Label(elapsed>=900 ? "Wait limit reached" : title+"  "+String(format:"%02d:%02d",seconds/60,seconds%60),systemImage:"timer")
                .font(.headline.monospacedDigit())
                .foregroundStyle(elapsed>=300 ? Color.brandGold : Color.white)
                .padding(.horizontal,16).padding(.vertical,10)
                .background(Color.plum.opacity(0.96),in:Capsule())
        }
    }
}

struct NavigationRide:View {
    @EnvironmentObject var store:DispatchStore
    let trip:Pickup
    @Binding var detailsOpen:Bool
    let back:()->Void
    @AppStorage("activeRideStop") private var savedStop=""
    @State private var ending=false
    @State private var working=false
    @State private var session=""
    private var riding:Bool {trip.status=="riding"}
    private var index:Int {
        guard riding,savedStop.hasPrefix(trip.id+":") else{return 0}
        return max(0,min(trip.stops.count,Int(savedStop.dropFirst(trip.id.count+1)) ?? 0))
    }
    var body:some View {
        RideMap(trip:trip,navigating:trip.status=="on the way" || riding,stop:index)
            .frame(maxWidth:.infinity,maxHeight:.infinity)
            .overlay(alignment:.top){
                HStack {
                    Button {back()} label:{Image(systemName:"chevron.left").frame(width:44,height:44)}
                        .background(Color.plum.opacity(0.94),in:Circle()).accessibilityLabel("Back")
                    Spacer()
                    Button {detailsOpen=true} label:{
                        HStack {
                            Text(trip.name).font(.subheadline.bold()).lineLimit(1)
                            Image(systemName:"ellipsis.circle")
                        }.padding(.horizontal,14).frame(height:44)
                    }.background(Color.plum.opacity(0.94),in:Capsule()).accessibilityHint("Ride details")
                }.foregroundStyle(.white).padding(.horizontal,12).padding(.top,4)
            }
            .overlay(alignment:.bottomLeading){
                SpeedBadges().padding(.leading,14).padding(.bottom,32).allowsHitTesting(false)
            }
            .safeAreaInset(edge:.bottom,spacing:0){controls}
            .toolbar(.hidden,for:.navigationBar,.tabBar)
            .confirmationDialog("Complete the ride and disconnect passengers?",isPresented:$ending,titleVisibility:.visible) {
                Button("End Ride",role:.destructive){
                    working=true
                    Task {await store.endRide(trip.id,session:session);working=false}
                }
            }
    }
    private var controls:some View {
        VStack(spacing:8){
            if trip.status=="approved",store.departureID==trip.id,!store.departureText.isEmpty {
                Text((store.departureDate ?? .distantFuture)<=Date() ? "Leave now · Pickup "+trip.date.formatted(date:.omitted,time:.shortened) : store.departureText)
                    .font(.subheadline.bold()).padding(12).background(Color.plum,in:Capsule())
            }
            if trip.status=="arrived",let arrival=trip.arrival {
                PickupCountdown(arrival:arrival,pickup:trip.time)
            }
            if !trip.paid && (trip.status=="arrived" || (trip.direct != true && trip.cash != true)) {
                Button(trip.payment+" · "+trip.amount){detailsOpen=true}
                    .font(.subheadline.bold()).padding(.horizontal,14).frame(minHeight:44)
                    .background(Color.plum,in:Capsule()).foregroundStyle(Color.brandGold)
            }
            if riding && index<trip.stops.count {
                Button("Leave stop \(index+1) · Next destination"){savedStop=trip.id+":"+String(index+1)}
                    .font(.subheadline.bold()).padding(.horizontal,14).frame(minHeight:44)
                    .background(Color.plum,in:Capsule()).foregroundStyle(Color.brandGold)
            }
            HStack(spacing:3){
                action("Go Enroute","location.fill","approved","on the way",trip.paid || trip.cash==true || trip.direct==true)
                action("Arrived","mappin.circle.fill","on the way","arrived")
                action(trip.date>Date() ? "Start Early":"Start Ride","car.fill","arrived","riding",trip.paid)
                if riding {action("End Ride","flag.checkered","riding","completed")}
            }.padding(5).background(Color.plum.opacity(0.96),in:RoundedRectangle(cornerRadius:21))
                .shadow(color:.black.opacity(0.25),radius:9,y:3)
        }.padding(.horizontal,10).padding(.bottom,6)
    }
    private func action(_ title:String,_ icon:String,_ stage:String,_ next:String,_ allowed:Bool=true)->some View {
        let enabled=trip.status==stage && allowed && !working
        return Button {
            if next=="completed" {
                guard let epoch=store.snapshot?.epoch else {store.error="Reconnect to end the ride.";return}
                session=epoch
                ending=true
            } else {
                working=true
                Task {
                    await store.call("status",["trip":trip.id,"status":next])
                    working=false
                }
            }
        } label:{
            VStack(spacing:4){
                Image(systemName:icon).font(.system(size:17,weight:.semibold))
                Text(title).font(.caption.bold()).lineLimit(1).minimumScaleFactor(0.75)
            }.frame(maxWidth:.infinity,minHeight:52)
                .foregroundStyle(enabled ? Color.plum : Color.white.opacity(0.68))
                .background(enabled ? Color.brandGold : Color.clear,in:RoundedRectangle(cornerRadius:16))
        }.buttonStyle(.plain).disabled(!enabled)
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
         .mapControls {}
    }
}
struct RideMap:View {
    @EnvironmentObject var store:DispatchStore
    let trip:Pickup
    var navigating=false
    var stop=0
    var carDisplay=false
    @State private var pickupTarget:CLLocationCoordinate2D?
    @State private var line:RideLine?
    @State private var error=""
    @State private var retry=0
    var body:some View {
        ZStack {
            Color.panel
            if trip.status=="approved",store.departureID==trip.id,let point=store.approachTarget {
                Map(interactionModes:[.pan,.zoom]) {
                    UserAnnotation()
                    Marker("Pickup",systemImage:"figure.wave",coordinate:point).tint(.green)
                    if let route=store.approachRoute {
                        MapPolyline(route.polyline).stroke(Color.brandGold,lineWidth:6)
                    }
                }.mapControls {MapUserLocationButton();MapCompass()}
                 .id(store.approachRoute.map { ObjectIdentifier($0) })
            } else if trip.status=="on the way",let point=pickupTarget {
                RoadGuidance(target:point,label:"Pickup",carDisplay:carDisplay).id("pickup"+trip.id)
            } else if let line, trip.status != "on the way" {
                if navigating {
                    let destinations=line.legs.compactMap{$0.last}
                    if destinations.indices.contains(stop) {
                        RoadGuidance(target:destinations[stop],label:stop<trip.stops.count ? "Stop \(stop+1)" : "Drop-off",carDisplay:carDisplay)
                            .id(trip.id+String(stop))
                    }
                } else {RouteDrawing(line:line)}
            } else if trip.status=="approved" && store.upcoming?.id==trip.id {
                Map(initialPosition:.userLocation(fallback:.automatic)) {UserAnnotation()}
            } else if !error.isEmpty {
                VStack(spacing:12){
                    Text(error).font(.callout).multilineTextAlignment(.center)
                    Button("Retry route"){retry+=1}.buttonStyle(.bordered)
                }.padding()
            } else {ProgressView("Loading route…")}
        }
        .task(id:trip.id+trip.status+trip.from+String(retry)){
            error="";line=nil
            do {
                if trip.status=="on the way" {
                    let point=try await store.pickupPoint(trip)
                    guard !Task.isCancelled else{return}
                    pickupTarget=point
                    return
                }
                pickupTarget=nil
                if trip.status=="approved" && store.upcoming?.id==trip.id {return}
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
    var carDisplay=false
    @State private var route:MKRoute?
    @State private var notice=""
    @State private var camera:MapCameraPosition = .userLocation(followsHeading:true,fallback:.automatic)
    @State private var stepIndex=0
    @State private var distance=0.0
    private var turns:[MKRoute.Step] {route?.steps.filter{!$0.instructions.isEmpty && $0.polyline.pointCount>1} ?? []}
    var body:some View {
        Map(position:$camera) {
            UserAnnotation()
            Marker(label,coordinate:target).tint(.red)
            if let route {MapPolyline(route.polyline).stroke(Color.brandGold,lineWidth:6)}
        }.mapStyle(.standard(elevation:.realistic,pointsOfInterest:.excludingAll))
         .mapControls {MapUserLocationButton();MapCompass()}.safeAreaPadding(.top,carDisplay ? 48:110)
         .overlay(alignment:.top){
            VStack(alignment:.leading,spacing:3){
                if !notice.isEmpty {Text(notice).font(.callout)}
                else if turns.indices.contains(stepIndex) {
                    Text(label+" · "+MKDistanceFormatter().string(fromDistance:distance)).font(.caption.bold()).foregroundStyle(Color.brandGold)
                    Text(turns[stepIndex].instructions).font(.headline)
                } else {Text(label).font(.headline)}
            }.padding(12).background(Color.plum.opacity(0.95),in:RoundedRectangle(cornerRadius:16))
             .padding(.horizontal,16).padding(.top,carDisplay ? 6:58)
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
                    notice=label=="Pickup" ? "Near pickup · Tap Arrived when parked" : "Near "+label
                } else if let match,match.offset<55 {
                    notice="";stepIndex=match.index;distance=match.remaining
                } else if Date().timeIntervalSince(lastRequest)>12 {
                    notice=route==nil ? "Finding route…" : "Updating route…"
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
            } else {notice=gps.authorizationStatus == .denied ? "Enable Location in Settings." : "Waiting for GPS…"}
            do {try await Task.sleep(for:.seconds(1))} catch {return}
        }
    }
}
