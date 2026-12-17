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

struct ReceiptButton: View {
    let trip:Pickup
    @EnvironmentObject private var store:DispatchStore
    @State private var confirm=false
    @State private var sending=false
    @State private var result=""
    var body:some View {
        if trip.paid && !trip.email.isEmpty {
            Button {confirm=true} label:{Label("Resend Receipt",systemImage:"envelope")}
                .disabled(sending)
                .alert("Email receipt to \(trip.email)?",isPresented:$confirm){
                    Button("Cancel",role:.cancel){}
                    Button("Send"){
                        sending=true
                        Task {
                            defer {sending=false}
                            do {
                                let response=try await store.dispatchRequest("emailReceipt",["trip":trip.id,"email":trip.email],as:[String:Bool].self)
                                result=response["ok"] == true ? "Receipt accepted for delivery." : "Receipt queued for delivery."
                            } catch {result=error.localizedDescription}
                        }
                    }
                } message:{Text("This sends a copy. No new charge will be made.")}
            if !result.isEmpty {Text(result).font(.footnote)}
        }
    }
}

private struct RiderContactSheet: View {
    struct Status:Decodable {
        let enabled,stopped:Bool
        let state:String
        let error:String?
    }
    let trip:Pickup
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var store:DispatchStore
    @State private var status:Status?
    @State private var draft=""
    @State private var notice=""
    @State private var busy=false
    @State private var permission=false
    @State private var calling=false
    var body:some View {
        NavigationStack {
            Form {
                Section(trip.name) {
                    Button {calling=true} label:{Label("Call Rider",systemImage:"phone.fill")}
                        .alert("Call \(trip.name)?",isPresented:$calling){
                            Button("Cancel",role:.cancel){}
                            Button("Call"){Task{await run("callRider")}}
                        } message:{Text("Answer the call from ZYPKC and press 1 to connect. The rider sees (816) 427-6459.")}
                    Text("Calls and texts use (816) 427-6459.").font(.footnote)
                }
                Section("Text Rider") {
                    if let status {
                        if status.stopped {
                            Text("This number opted out. The rider can text START to (816) 427-6459.")
                        } else if status.enabled {
                            TextField("Message",text:$draft,axis:.vertical).lineLimit(2...6)
                            Button("Send Text"){Task{await run("driverText")}}
                                .disabled(draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || draft.count>480)
                        } else {
                            Text("Ride texts are off. Ask the rider before enabling them.")
                            Button("Enable Ride Texts"){permission=true}
                                .alert("Did the rider agree?",isPresented:$permission){
                                    Button("Cancel",role:.cancel){}
                                    Button("Yes, enable"){Task{await run("enableRideTexts")}}
                                } message:{Text("Ask the rider if ZYPKC may text \(trip.phone.usPhone) about this ride, including arrival and payment. Optional. Frequency varies. Message and data rates may apply. Reply STOP to stop or HELP for help. If already at pickup, the arrival text will be requested now.")}
                        }
                        if status.state != "none" {
                            Text("Last ride text · "+status.state.capitalized+(status.error.map{" · "+$0} ?? "")).font(.footnote)
                        }
                    }
                    Button("Refresh status"){Task{await run("contactStatus")}}
                }
                if !notice.isEmpty {Text(notice).foregroundStyle(Color.brandGold)}
                if !trip.messages.isEmpty {
                    Section("Recent messages"){
                        ForEach(trip.messages.indices.suffix(6),id:\.self){i in
                            Text((trip.messages[i].driver ? "You · ":"Rider · ")+trip.messages[i].text)
                        }
                    }
                }
                ReceiptButton(trip:trip)
            }
            .disabled(busy)
            .navigationTitle("Contact Rider").navigationBarTitleDisplayMode(.inline)
            .toolbar{ToolbarItem(placement:.confirmationAction){Button("Done"){dismiss()}}}
            .task{await run("contactStatus")}
        }
    }
    private func run(_ op:String) async {
        guard !busy else{return}
        busy=true
        defer {busy=false}
        notice=""
        let args:[String:Any]=["trip":trip.id,"number":"+1"+String(trip.phone.suffix(10)),"text":draft,"confirmed":op=="enableRideTexts"]
        do {
            if op=="callRider" {
                _ = try await store.dispatchRequest(op,args,as:[String:Bool].self)
                notice="Answer the ZYPKC call and press 1."
            } else {
                status=try await store.dispatchRequest(op,args,as:Status.self)
                if op=="driverText" {
                    draft=""
                    await store.call("trips")
                }
            }
        } catch {notice=error.localizedDescription}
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
    @State private var contacting=false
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
            .sheet(isPresented:$contacting){RiderContactSheet(trip:trip)}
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
            HStack(spacing:8) {
                if trip.status=="arrived",let arrival=trip.arrival {
                    RideClock(label:"Waiting",since:arrival)
                } else if riding,let started=trip.history?.startedAt {
                    RideClock(label:"Time in car",since:started)
                }
                if !trip.phone.isEmpty {
                Button {contacting=true} label:{
                    Label("Contact Rider",systemImage:"phone.bubble.fill")
                        .font(.subheadline.bold()).padding(.horizontal,18).frame(minHeight:44)
                        .foregroundStyle(Color.brandGold).background(Color.plum,in:Capsule())
                }
            }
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
            MapPolyline(coordinates:points).stroke(Color.red,lineWidth:5)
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
                        MapPolyline(route.line).stroke(Color.red,lineWidth:6)
                    }
                }.mapStyle(.standard(elevation:.flat,showsTraffic:true)).mapControls {MapUserLocationButton();MapCompass()}
                 .id(store.approachRoute?.id)
            } else if trip.status=="on the way",let point=pickupTarget {
                RoadGuidance(key:trip.id+":pickup",target:point,label:"Pickup",carDisplay:carDisplay).id("pickup"+trip.id)
            } else if let line, trip.status != "on the way" {
                if navigating {
                    let destinations=line.legs.compactMap{$0.last}
                    if destinations.indices.contains(stop) {
                        RoadGuidance(key:trip.routeKey+":leg"+String(stop),target:destinations[stop],label:stop<trip.stops.count ? "Stop \(stop+1)" : "Drop-off",carDisplay:carDisplay)
                            .id(trip.routeKey+":"+String(stop))
                    }
                } else {RouteDrawing(line:line)}
            } else if trip.status=="approved" && store.upcoming?.id==trip.id {
                Map(initialPosition:.userLocation(fallback:.automatic),interactionModes:[.pan,.zoom]) {UserAnnotation()}.mapStyle(.standard(elevation:.flat))
            } else if carDisplay {
                Map(initialPosition:.userLocation(followsHeading:true,fallback:.automatic),interactionModes:[]){
                    UserAnnotation()
                }.mapStyle(.standard(elevation:.flat,pointsOfInterest:.excludingAll,showsTraffic:true))
                 .mapControls {}
            } else if !error.isEmpty {
                VStack(spacing:12){
                    Text(error).font(.callout).multilineTextAlignment(.center)
                    Button("Retry route"){retry+=1}.buttonStyle(.bordered)
                }.padding()
            } else {ProgressView("Loading route…")}
        }
        .task(id:trip.routeKey+trip.status+trip.from+String(retry)){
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
                    throw URLError(.badServerResponse)
                }
                line=result
            } catch {
                guard !Task.isCancelled else{return}
                if carDisplay {
                    do {try await Task.sleep(for:.seconds(12))} catch {return}
                    retry+=1
                } else {self.error=error.localizedDescription}
            }
        }
    }
}
struct TrafficRoutes: Decodable {
    let routes:[TrafficRoute]
}
struct TrafficRoute: Decodable {
    struct Step:Decodable {
        let instruction:String
        let seconds:Double
        let points:[[Double]]
    }
    let name:String
    let seconds:Double
    let steps:[Step]
}
extension DispatchStore {
    func traffic(from fix:CLLocation,to target:CLLocationCoordinate2D) async throws -> [RoadPath] {
        let response=try await dispatchRequest("trafficRoutes",[
            "origin":[fix.coordinate.latitude,fix.coordinate.longitude],
            "destination":[target.latitude,target.longitude]
        ],as:TrafficRoutes.self)
        return response.routes.compactMap{RoadPath($0)}.sorted{$0.seconds < $1.seconds}
    }
}

struct RoadPath {
    struct Segment {
        let a,b:MKMapPoint
        let start,length:Double
    }
    struct Turn {
        let text:String
        let end,seconds:Double
    }
    struct Match {
        let offset,progress:Double
        let segment:Int
    }
    let id=UUID()
    let name:String
    let seconds:Double
    let line:MKPolyline
    private(set) var segments=[Segment]()
    private(set) var turns=[Turn]()
    private(set) var length=0.0
    init?(_ route:TrafficRoute) {
        name=route.name
        seconds=route.seconds
        var points=[CLLocationCoordinate2D]()
        var elapsed=0.0
        for step in route.steps {
            for pair in step.points where pair.count==2 {
                let point=CLLocationCoordinate2D(latitude:pair[0],longitude:pair[1])
                guard CLLocationCoordinate2DIsValid(point) else{return nil}
                if let last=points.last {
                    let a=MKMapPoint(last),b=MKMapPoint(point),d=a.distance(to:b)
                    if d<0.1 {continue}
                    segments.append(Segment(a:a,b:b,start:length,length:d))
                    length+=d
                }
                points.append(point)
            }
            elapsed+=step.seconds
            if !step.instruction.isEmpty {turns.append(Turn(text:step.instruction,end:length,seconds:elapsed))}
        }
        guard points.count>1,length>0 else{return nil}
        line=MKPolyline(coordinates:points,count:points.count)
    }
    func match(_ point:MKMapPoint,after minimum:Double=0)->Match {
        var best=Match(offset:.infinity,progress:0,segment:0)
        for (i,s) in segments.enumerated() where s.start+s.length>=minimum {
            let dx=s.b.x-s.a.x,dy=s.b.y-s.a.y
            let f=min(1,max(0,((point.x-s.a.x)*dx+(point.y-s.a.y)*dy)/(dx*dx+dy*dy)))
            let offset=point.distance(to:MKMapPoint(x:s.a.x+dx*f,y:s.a.y+dy*f))
            if offset<best.offset {best=Match(offset:offset,progress:s.start+f*s.length,segment:i)}
        }
        return best
    }
    // Compare actual roads, since two alternatives can share a highway name.
    func diverges(from old:RoadPath)->Bool {
        for i in stride(from:0,to:segments.count,by:max(1,segments.count/160)) {
            if old.match(segments[i].a).offset>45 {return true}
        }
        return false
    }
}

@MainActor final class RoadGuide:ObservableObject {
    static let shared=RoadGuide()
    @Published private(set) var path:RoadPath?
    @Published private(set) var fix:CLLocation?
    @Published private(set) var heading=0.0
    @Published private(set) var direction="Finding route…"
    @Published private(set) var then=""
    @Published private(set) var remaining=0.0
    @Published private(set) var meters=0.0
    @Published private(set) var seconds=0.0
    @Published private(set) var message=""
    @Published private(set) var fetching=false
    private(set) var target:CLLocationCoordinate2D?
    private(set) var label=""
    private(set) var key=""
    private var clients=Set<UUID>()
    private var loop:Task<Void,Never>?
    private var request:Task<Void,Never>?
    private var refresh=Date.distantPast
    private var manual=false
    private var progress=0.0
    private var clearAt=Date.distantPast
    private var offRoad=0
    private var retryAfter=Date.distantPast
    var arrow:String {
        let text=direction.lowercased()
        if text.contains("u-turn"){return text.contains("right") ? "arrow.uturn.right":"arrow.uturn.left"}
        if text.contains("roundabout"){return "arrow.triangle.2.circlepath"}
        if text.contains("left"){return "arrow.turn.up.left"}
        if text.contains("right"){return "arrow.turn.up.right"}
        if text.contains("destination"){return "flag.checkered"}
        return "arrow.up"
    }
    func attach(_ token:UUID,key:String,target:CLLocationCoordinate2D,label:String){
        if self.key != key {
            stop()
            self.key=key
            self.target=target
            self.label=label
            loop=Task {await self.follow(target)}
        }
        clients.insert(token)
    }
    func detach(_ token:UUID){
        clients.remove(token)
        if clients.isEmpty {stop()}
    }
    private func stop(){
        loop?.cancel(); request?.cancel()
        clients.removeAll()
        key="";target=nil;path=nil;fix=nil;progress=0;heading=0
        meters=0;seconds=0;remaining=0;offRoad=0
        fetching=false;manual=false;refresh = .distantPast;retryAfter = .distantPast
        direction="Finding route…";then="";message=""
    }
    private func banner(_ text:String) {
        message=text;clearAt=Date().addingTimeInterval(6)
    }
    func alternate(){
        guard let fix,let target,abs(fix.timestamp.timeIntervalSinceNow)<10 else{banner("Waiting for GPS");return}
        calculate(fix,target,alternate:path != nil)
    }
    private func calculate(_ start:CLLocation,_ target:CLLocationCoordinate2D,alternate:Bool){
        guard !fetching else{return}
        fetching=true
        retryAfter=Date().addingTimeInterval(12)
        refresh=Date().addingTimeInterval(15)
        if alternate {banner("Checking other roads…")}
        request=Task {
            defer {if !Task.isCancelled {self.fetching=false}}
            do {
                let choices=try await DispatchStore.shared.traffic(from:start,to:target)
                try Task.checkCancellation()
                guard let fastest=choices.first else{throw URLError(.badServerResponse)}
                let next:RoadPath
                if alternate,let current=path {
                    guard let other=choices.first(where:{$0.diverges(from:current)}) else{
                        banner("No other route available")
                        refresh=Date().addingTimeInterval(75)
                        return
                    }
                    next=other
                    manual=true
                    banner(other.name.isEmpty ? "Alternate route selected":"Via "+other.name)
                } else {
                    next=fastest
                    manual=false
                    message=""
                }
                path=next
                progress=0;offRoad=0
                refresh=Date().addingTimeInterval(90)
                if let fix {update(fix,target)}
            } catch {
                if !Task.isCancelled {banner(path==nil ? "Route unavailable · Retrying":"Keeping current route")}
            }
        }
    }
    private func update(_ location:CLLocation,_ target:CLLocationCoordinate2D){
        let near=location.distance(from:CLLocation(latitude:target.latitude,longitude:target.longitude))<25
        if near {
            direction="Near "+label;then="";remaining=0;meters=0;seconds=0
            return
        }
        guard let path else {
            if Date()>=refresh {calculate(location,target,alternate:false)}
            return
        }
        let match=path.match(MKMapPoint(location.coordinate),after:max(0,progress-40))
        if match.offset>max(40,location.horizontalAccuracy*1.3) {
            offRoad+=1
            if offRoad>=3 && !fetching && Date()>=retryAfter {
                banner("Recalculating…")
                calculate(location,target,alternate:false)
                offRoad=0
            }
            return
        }
        offRoad=0
        progress=max(progress,match.progress)
        meters=max(0,path.length-progress)
        if location.course<0 || location.speed<1.5 {
            let s=path.segments[match.segment]
            heading=atan2(s.b.x-s.a.x,s.a.y-s.b.y)*180/Double.pi
        }
        if let i=path.turns.firstIndex(where:{$0.end>progress+3}) {
            let turn=path.turns[i]
            direction=turn.text
            remaining=turn.end-progress
            then=i+1<path.turns.count ? path.turns[i+1].text:""
            let start=i>0 ? path.turns[i-1].end:0
            let elapsed=i>0 ? path.turns[i-1].seconds:0
            let fraction=(progress-start)/max(1,turn.end-start)
            seconds=max(0,path.seconds-elapsed-fraction*(turn.seconds-elapsed))
        } else {
            direction="Continue to "+label;remaining=meters;then=""
            seconds=path.seconds*meters/path.length
        }
        if !manual && Date()>=refresh {calculate(location,target,alternate:false)}
    }
    private func follow(_ target:CLLocationCoordinate2D) async {
        let gps=CLLocationManager()
        gps.activityType = .automotiveNavigation
        gps.desiredAccuracy=kCLLocationAccuracyBestForNavigation
        if gps.authorizationStatus == .notDetermined {gps.requestWhenInUseAuthorization()}
        gps.allowsBackgroundLocationUpdates=true
        gps.startUpdatingLocation()
        defer {gps.stopUpdatingLocation()}
        while !Task.isCancelled {
            if Date()>clearAt {message=""}
            if let position=gps.location,position.horizontalAccuracy>=0,position.horizontalAccuracy<55,abs(position.timestamp.timeIntervalSinceNow)<10 {
                if message=="Waiting for GPS" || message=="Enable Location in Settings" {message=""}
                if fix?.timestamp != position.timestamp {
                    if position.course>=0 && position.speed>=1.5 {heading=position.course}
                    update(position,target)
                    withAnimation(.linear(duration:0.7)){fix=position}
                } else if path==nil && Date()>=refresh {update(position,target)}
            } else {banner(gps.authorizationStatus == .denied ? "Enable Location in Settings":"Waiting for GPS")}
            do {try await Task.sleep(for:.milliseconds(500))} catch {return}
        }
    }
}

struct RoadGuidance:View {
    let key:String
    let target:CLLocationCoordinate2D
    let label:String
    let carDisplay:Bool
    @ObservedObject private var guide=RoadGuide.shared
    @State private var token=UUID()
    @State private var camera:MapCameraPosition = .userLocation(fallback:.automatic)
    @State private var following=true
    private func distance(_ meters:Double)->String {
        meters<160 ? String(Int((meters*3.28084/10).rounded())*10)+" ft":String(format:"%.1f mi",meters/1609.344)
    }
    private func track(){
        guard following,let fix=guide.fix else{return}
        let angle=guide.heading * .pi/180
        let p=MKMapPoint(fix.coordinate)
        let range=min(1350,max(420,fix.speed*40))
        let lead=range*0.16*MKMapPointsPerMeterAtLatitude(fix.coordinate.latitude)
        let lateral=carDisplay ? range*0.14*MKMapPointsPerMeterAtLatitude(fix.coordinate.latitude):0
        let center=MKMapPoint(x:p.x+sin(angle)*lead-cos(angle)*lateral,y:p.y-cos(angle)*lead-sin(angle)*lateral)
        withAnimation(.linear(duration:0.7)){
            camera = .camera(MapCamera(centerCoordinate:center.coordinate,distance:range,heading:guide.heading,pitch:0))
        }
    }
    var body:some View {
        Map(position:$camera,interactionModes:carDisplay ? []:[.pan,.zoom]) {
            if let path=guide.path {
                MapPolyline(path.line).stroke(.white.opacity(0.75),lineWidth:11)
                MapPolyline(path.line).stroke(Color.red,lineWidth:8)
            }
            Marker(label,coordinate:target).tint(.red)
            if let position=guide.fix {
                Annotation("Vehicle",coordinate:position.coordinate) {
                    Image(systemName:"location.north.fill")
                        .font(.system(size:25,weight:.bold)).foregroundStyle(Color.red)
                        .rotationEffect(.degrees(following ? 0:guide.heading))
                        .frame(width:46,height:46).background(.white,in:Circle())
                        .overlay(Circle().stroke(Color.red,lineWidth:3)).shadow(radius:5)
                }.annotationTitles(.hidden)
            }
        }.mapStyle(.standard(elevation:.flat,pointsOfInterest:.excludingAll,showsTraffic:true))
        .mapControls {}
        .onAppear {guide.attach(token,key:key,target:target,label:label);track()}
        .onDisappear {guide.detach(token)}
        .onChange(of:guide.fix?.timestamp){_,_ in track()}
        .onChange(of:camera.positionedByUser){_,moved in if moved {following=false}}
        .overlay(alignment:.topLeading){
            if !carDisplay {
                VStack(alignment:.leading,spacing:5){
                    HStack {
                        Image(systemName:guide.arrow).font(.title.bold())
                        if guide.remaining>0 {Text(distance(guide.remaining)).font(.title2.bold()).monospacedDigit()}
                    }
                    Text(guide.direction).font(.headline).lineLimit(3)
                    if !guide.then.isEmpty {
                        Divider().overlay(.white.opacity(0.4))
                        Text("Then  "+guide.then).font(.subheadline).lineLimit(2)
                    }
                }.foregroundStyle(.white).padding(13).frame(maxWidth:256,alignment:.leading)
                    .background(Color(red:0,green:0.36,blue:0.39),in:RoundedRectangle(cornerRadius:17))
                    .shadow(radius:4).padding(.leading,12).padding(.top,56)
            }
        }
        .overlay(alignment:.trailing){
            if !carDisplay {
                VStack(spacing:12){
                    Button {following=true;track()} label:{
                        Image(systemName:"location.fill").frame(width:50,height:50).background(Color.plum,in:Circle())
                    }.accessibilityLabel("Follow vehicle")
                    Button {guide.alternate()} label:{
                        VStack(spacing:3){
                            Image(systemName:"arrow.triangle.branch").font(.title2)
                            Text("Reroute").font(.caption2.bold())
                        }.frame(width:68,height:62).background(Color.plum,in:RoundedRectangle(cornerRadius:16))
                    }.disabled(guide.fetching || guide.path==nil)
                }.foregroundStyle(.white).padding(.trailing,10)
            }
        }
        .overlay(alignment:.bottom){
            VStack(spacing:8){
                if !guide.message.isEmpty && !carDisplay {
                    Text(guide.message).font(.subheadline.bold()).padding(10).background(Color.plum,in:Capsule())
                }
                if guide.path != nil && !carDisplay {
                    HStack(spacing:15){
                        Text(Date().addingTimeInterval(guide.seconds).formatted(date:.omitted,time:.shortened))
                        Text(String(Int(ceil(guide.seconds/60)))+" min")
                        Text(distance(guide.meters))
                    }.font(.subheadline.bold().monospacedDigit()).padding(13).background(Color.plum,in:RoundedRectangle(cornerRadius:14))
                }
            }.foregroundStyle(.white).padding(.leading,56).padding(.bottom,36)
        }
    }
}
