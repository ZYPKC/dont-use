import CarPlay
import MapKit
import SwiftUI

// Register both CarPlay connection signatures. iOS supplies the window for map sessions.
@MainActor
final class CarDisplayDelegate:NSObject,CPTemplateApplicationSceneDelegate,CPMapTemplateDelegate {
    private let store=DispatchStore.shared
    private let guide=RoadGuide.shared
    private lazy var template=CPMapTemplate()
    private let tasks=DrivingTaskScreen()
    func templateApplicationScene(_ scene:CPTemplateApplicationScene,didConnect controller:CPInterfaceController) {
        guard display == nil else{return}
        tasks.connect(controller)
    }
    func templateApplicationScene(_ scene:CPTemplateApplicationScene,didDisconnectInterfaceController controller:CPInterfaceController) {
        tasks.disconnect()
    }
    private var session:CPNavigationSession?
    private var trip:CPTrip?
    private var leg=""
    private var instruction=""
    private var canceled=""
    private var controls=""
    private var working=false
    private var confirmRide:String?
    private var confirmUntil=Date.distantPast
    private var ticking:Task<Void,Never>?
    private lazy var alternate:CPMapButton = {
        let button=CPMapButton { [weak self] _ in
            guard let self else{return}
            if self.canceled==self.guide.key {
                self.canceled=""
                self.refresh()
            } else {
                self.guide.alternate()
            }
        }
        button.image=UIImage(systemName:"arrow.triangle.branch")
        return button
    }()
    private var current:Pickup? {
        store.trips.first{["riding","on the way","arrived"].contains($0.status)} ?? store.upcoming
    }
    private func estimates(_ meters:Double,_ seconds:Double)->CPTravelEstimates {
        let distance=Measurement(value:meters,unit:UnitLength.meters)
        return CPTravelEstimates(distanceRemaining:distance.converted(to:meters<160 ? .feet:.miles),timeRemaining:max(0,seconds))
    }
    private func finish(){
        session?.finishTrip()
        session=nil;trip=nil;leg="";instruction=""
    }
    func mapTemplateDidCancelNavigation(_ mapTemplate:CPMapTemplate) {
        canceled=guide.key
        session?.cancelTrip()
        session=nil;trip=nil;leg="";instruction=""
    }
    private func refresh(){
        let ride=current
        refreshButtons(ride)
        guard let ride,["riding","on the way"].contains(ride.status),
              guide.key.hasPrefix(ride.id+":"),let target=guide.target else{
            if session != nil {finish()}
            alternate.isHidden=true
            if guide.key.isEmpty {canceled=""}
            return
        }
        if leg != guide.key {finish()}
        alternate.isHidden=guide.path==nil
        alternate.isEnabled = !guide.fetching
        alternate.image=UIImage(systemName:canceled==guide.key ? "location.fill":"arrow.triangle.branch")
        guard canceled != guide.key,let path=guide.path else{return}
        if session==nil {
            let place=MKMapItem(placemark:MKPlacemark(coordinate:target))
            place.name=guide.label
            let choice=CPRouteChoice(summaryVariants:[path.name.isEmpty ? guide.label:path.name],
                additionalInformationVariants:[guide.label],selectionSummaryVariants:[guide.label])
            let route=CPTrip(origin:MKMapItem.forCurrentLocation(),destination:place,routeChoices:[choice])
            trip=route
            leg=guide.key
            session=template.startNavigationSession(for:route)
        }
        guard let session,let trip else{return}
        let info=guide.message.isEmpty ? guide.direction:guide.message
        let identity=path.id.uuidString+info+guide.then
        let turnTime=guide.seconds*min(1,guide.remaining/max(1,guide.meters))
        let next=estimates(guide.remaining,turnTime)
        if identity != instruction {
            let maneuver=CPManeuver()
            maneuver.symbolImage=UIImage(systemName:guide.arrow)
            maneuver.instructionVariants=[info]
            maneuver.initialTravelEstimates=next
            var turns=[maneuver]
            if !guide.then.isEmpty && guide.message.isEmpty {
                let second=CPManeuver()
                second.instructionVariants=[guide.then]
                turns.append(second)
            }
            session.upcomingManeuvers=turns
            instruction=identity
        }
        if let first=session.upcomingManeuvers.first {session.updateEstimates(next,for:first)}
        template.updateEstimates(estimates(guide.meters,guide.seconds),for:trip)
    }
    private func refreshButtons(_ ride:Pickup?){
        guard let ride else{
            if !controls.isEmpty {template.trailingNavigationBarButtons=[];controls=""}
            return
        }
        let stop=UserDefaults.standard.string(forKey:"activeRideStop") ?? ""
        let index=stop.hasPrefix(ride.id+":") ? Int(stop.dropFirst(ride.id.count+1)) ?? 0:0
        let confirm=confirmRide==ride.id && confirmUntil>Date()
        let token=[ride.id,ride.name,ride.status,ride.payment,String(ride.paid),String(ride.deferred == true),String(ride.stops.count),stop,String(confirm),String(working),String(store.connected)].joined(separator:"|")
        if token==controls {return}
        controls=token
        let title:String
        switch ride.status {
        case "approved": title="Go Enroute"
        case "on the way": title="Arrived"
        case "arrived": title=ride.paid ? "Start Ride":"Payment due"
        default: title=index<ride.stops.count ? "Next stop":confirm ? "Confirm End":"End Ride"
        }
        let action=CPBarButton(title:working ? "Updating…":title){[weak self] _ in
            Task { @MainActor in
                guard let self, !self.working,self.current?.id==ride.id,self.current?.status==ride.status else{return}
                self.working=true
                defer {self.working=false;self.refresh()}
                if ride.status=="riding" {
                    if index<ride.stops.count {
                        UserDefaults.standard.set(ride.id+":"+String(index+1),forKey:"activeRideStop")
                    } else if confirm && self.confirmUntil>Date(),let epoch=self.store.snapshot?.epoch {
                        self.confirmRide=nil
                        self.confirmUntil = .distantPast
                        await self.store.endRide(ride.id,session:epoch)
                    } else {self.confirmRide=ride.id;self.confirmUntil=Date().addingTimeInterval(8)}
                } else if let next=["approved":"on the way","on the way":"arrived","arrived":"riding"][ride.status] {
                    await self.store.call("status",["trip":ride.id,"status":next,"early":next=="riding"])
                }
            }
        }
        action.isEnabled = !working && store.connected && (ride.status != "arrived" || ride.paid) && ride.deferred != true
        let name=CPBarButton(title:ride.name,handler:nil)
        name.isEnabled=false
        template.trailingNavigationBarButtons=[action,name]
    }
    private var controller:CPInterfaceController?
    private var display:CPWindow?
    private var monitor:Task<Void,Never>?
    func templateApplicationScene(_ scene:CPTemplateApplicationScene,didConnect interfaceController:CPInterfaceController,to window:CPWindow) {
        tasks.disconnect()
        controller=interfaceController
        display=window
        let store=DispatchStore.shared
        let map=CarDisplay().environmentObject(store).preferredColorScheme(.dark)
        window.rootViewController=UIHostingController(rootView:map)
        template.mapDelegate=self
        template.mapButtons=[alternate]
        alternate.isHidden=true
        template.automaticallyHidesNavigationBar=false
        interfaceController.setRootTemplate(template,animated:false){[weak self] success,_ in
            guard let self,success else{return}
            self.ticking=Task { [weak self] in
                while !Task.isCancelled {
                    self?.refresh()
                    do {try await Task.sleep(for:.seconds(1))} catch {return}
                }
            }
        }
        monitor=Task {await store.loop()}
    }
    func templateApplicationScene(_ scene:CPTemplateApplicationScene,didDisconnect interfaceController:CPInterfaceController,from window:CPWindow) {
        monitor?.cancel()
        monitor=nil
        ticking?.cancel();ticking=nil;finish();canceled="";controls="";confirmRide=nil
        window.rootViewController=nil
        display=nil
        controller=nil
    }
}

// Apple delivers the non-window scene callbacks for the Driving Task entitlement.
@MainActor
private final class DrivingTaskScreen {
    private let store=DispatchStore.shared
    private var list:CPListTemplate?
    private var monitor:Task<Void,Never>?
    private var polling:Task<Void,Never>?
    private var last=""
    private var working=false
    private var confirming:String?
    private var message=""
    private var current:Pickup? {
        store.trips.first{["riding","arrived","on the way"].contains($0.status)} ?? store.upcoming
    }

    func connect(_ controller:CPInterfaceController) {
        disconnect()
        let root=CPListTemplate(title:"ZYPKC Driver",sections:[])
        list=root
        last=""
        refresh()
        controller.setRootTemplate(root,animated:false,completion:nil)
        polling=Task {await DispatchStore.shared.loop()}
        monitor=Task { [weak self] in
            while !Task.isCancelled {
                self?.refresh()
                do {try await Task.sleep(for:.seconds(1))} catch {return}
            }
        }
    }
    func disconnect() {
        monitor?.cancel()
        polling?.cancel()
        list=nil
        confirming=nil
    }
    private func refresh(){
        guard let list else{return}
        let ride=current
        let guide=RoadGuide.shared
        let active=ride.map { guide.key.hasPrefix($0.id+":") && ["on the way","riding"].contains($0.status) } ?? false
        let route=active ? guide.path:nil
        let routeDetail=guide.message.isEmpty ? (route?.name ?? "")+" · "+String(Int(ceil(guide.seconds/60)))+" min":guide.message
        let fields:[String?]=[ride?.id,ride?.status,ride?.name,ride?.payment,ride?.amount,ride?.from,ride?.to,ride?.date.rideStamp,confirming,message,route?.id.uuidString,active ? routeDetail:nil,String(guide.fetching)]
        let token=fields.compactMap{$0}.joined(separator:"|")+String(working)+String(store.connected)+String(store.tripsLoaded)
        guard last != token else{return}
        last=token
        var rows=[CPListItem]()
        if let ride,store.connected {
            let ending=confirming==ride.id && ride.status=="riding"
            let place=ride.status=="riding" ? ride.to:ride.from
            let info=CPListItem(text:ride.name+" · "+ride.status.capitalized,detailText:place)
            info.isEnabled=false
            rows.append(info)
            let title:String
            switch ride.status {
            case "approved":title="Go Enroute"
            case "on the way":title="Arrived"
            case "arrived":title=ride.paid ? (ride.date>Date() ? "Start Ride Early":"Start Ride"):"Collect payment on iPhone"
            default:title=ending ? "Confirm End Ride":"End Ride"
            }
            let detail=ride.status=="approved" ? ride.date.rideStamp : ride.payment+" · "+ride.amount
            let action=CPListItem(text:working ? "Updating ride…":title,detailText:message.isEmpty ? detail:message)
            action.isEnabled = !working && (ride.status != "arrived" || ride.paid) && ride.deferred != true
            action.handler={ [weak self] _,done in
                done()
                Task { @MainActor in await self?.advance(ride,ending:ending) }
            }
            rows.append(action)
            if route != nil && !ending {
                let reroute=CPListItem(text:guide.fetching ? "Checking routes…":"Reroute",detailText:routeDetail,image:UIImage(systemName:"arrow.triangle.branch"))
                reroute.isEnabled = !guide.fetching
                let leg=guide.key
                reroute.handler={ _,done in
                    done()
                    Task { @MainActor in
                        if guide.key==leg {guide.alternate()}
                    }
                }
                rows.append(reroute)
            }
            if ending {
                let cancel=CPListItem(text:"Keep riding",detailText:nil)
                cancel.handler={ [weak self] _,done in
                    done()
                    Task { @MainActor in self?.confirming=nil;self?.refresh() }
                }
                rows.append(cancel)
            }
        } else {
            let idle=CPListItem(text:store.connected ? (store.tripsLoaded ? "No upcoming rides":"Loading rides…"):"Open ZYPKC Driver on iPhone",detailText:nil)
            idle.isEnabled=false
            rows.append(idle)
        }
        list.updateSections([CPListSection(items:rows)])
    }
    private func advance(_ ride:Pickup,ending:Bool) async {
        guard !working,current?.id==ride.id,current?.status==ride.status else{return}
        working=true
        message=""
        refresh()
        defer {working=false;refresh()}
        if ride.status=="riding" {
            guard ending,confirming==ride.id else{confirming=ride.id;return}
            confirming=nil
            guard let epoch=store.snapshot?.epoch else{message="Check connection on iPhone";return}
            await store.endRide(ride.id,session:epoch)
        } else {
            guard let next=["approved":"on the way","on the way":"arrived","arrived":"riding"][ride.status] else{return}
            await store.call("status",["trip":ride.id,"status":next,"early":next=="riding"])
        }
        if !store.error.isEmpty {message=store.error}
    }
}

private struct CarDisplay:View {
    @EnvironmentObject var store:DispatchStore
    @AppStorage("activeRideStop") private var savedStop=""
    var body:some View {
        Group {
            if let ride=store.trips.first(where:{["on the way","riding"].contains($0.status)}) {
                let prefix=ride.id+":"
                let stop=savedStop.hasPrefix(prefix) ? Int(savedStop.dropFirst(prefix.count)) ?? 0 : 0
                RideMap(trip:ride,navigating:true,stop:max(0,min(stop,ride.stops.count)),carDisplay:true)
                    .id(ride.id+":"+ride.status)
            } else {
                Map(initialPosition:.userLocation(followsHeading:true,fallback:.automatic),interactionModes:[]){
                    UserAnnotation()
                }.mapStyle(.standard(elevation:.realistic,pointsOfInterest:.excludingAll,showsTraffic:true))
                 .mapControls {}
            }
        }.ignoresSafeArea().allowsHitTesting(false)
    }
}
