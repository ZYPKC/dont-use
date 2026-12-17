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
