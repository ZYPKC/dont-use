import CarPlay
import MapKit
import SwiftUI

// The signing pipeline registers this scene only for navigation profiles.
@MainActor
final class CarDisplayDelegate:NSObject,CPTemplateApplicationSceneDelegate {
    private var controller:CPInterfaceController?
    private var display:CPWindow?
    private var monitor:Task<Void,Never>?
    func templateApplicationScene(_ scene:CPTemplateApplicationScene,didConnect interfaceController:CPInterfaceController,to window:CPWindow) {
        controller=interfaceController
        display=window
        let store=DispatchStore.shared
        let map=CarDisplay().environmentObject(store).preferredColorScheme(.dark)
        window.rootViewController=UIHostingController(rootView:map)
        interfaceController.setRootTemplate(CPMapTemplate(),animated:false,completion:nil)
        monitor=Task {await store.loop()}
    }
    func templateApplicationScene(_ scene:CPTemplateApplicationScene,didDisconnectInterfaceController interfaceController:CPInterfaceController,from window:CPWindow) {
        monitor?.cancel()
        monitor=nil
        window.rootViewController=nil
        display=nil
        controller=nil
    }
}

// Apple delivers the non-window scene callbacks for the Driving Task entitlement.
@MainActor
final class DriverTaskDelegate:NSObject,CPTemplateApplicationSceneDelegate {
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

    func templateApplicationScene(_ scene:CPTemplateApplicationScene,didConnect controller:CPInterfaceController) {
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
    func templateApplicationScene(_ scene:CPTemplateApplicationScene,didDisconnect controller:CPInterfaceController) {
        monitor?.cancel()
        polling?.cancel()
        list=nil
        confirming=nil
    }
    private func refresh(){
        guard let list else{return}
        let ride=current
        let fields:[String?]=[ride?.id,ride?.status,ride?.name,ride?.payment,ride?.amount,ride?.from,ride?.to,ride?.date.rideStamp,confirming,message]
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
        ZStack(alignment:.bottomLeading) {
            if let ride=store.trips.first(where:{["on the way","arrived","riding"].contains($0.status)}) ?? store.upcoming {
                let prefix=ride.id+":"
                let stop=savedStop.hasPrefix(prefix) ? Int(savedStop.dropFirst(prefix.count)) ?? 0 : 0
                RideMap(trip:ride,navigating:["on the way","riding"].contains(ride.status),stop:max(0,min(stop,ride.stops.count)),carDisplay:true)
                    .id(ride.id)
                if ride.status=="arrived",let arrival=ride.arrival {
                    PickupCountdown(arrival:arrival,pickup:ride.time)
                        .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.top).padding(.top,8)
                }
            } else {
                Map(initialPosition:.userLocation(followsHeading:true,fallback:.automatic),interactionModes:[]){
                    UserAnnotation()
                }.mapControls {}
            }
            SpeedBadges().padding(.leading,12).padding(.bottom,12)
        }.allowsHitTesting(false)
    }
}
