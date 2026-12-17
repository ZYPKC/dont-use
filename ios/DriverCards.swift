import SwiftUI
import StripePaymentSheet

func rideMoney(_ cents:Int)->String {
    (Double(cents)/100).formatted(.currency(code:"USD").locale(Locale(identifier:"en_US")))
}
extension String {
    var usPhone:String {
        let digits=filter{$0.isNumber}
        guard digits.count==10 || (digits.count==11 && digits.hasPrefix("1")) else{return self}
        let n=digits.suffix(10)
        return "(\(n.prefix(3))) \(n.dropFirst(3).prefix(3))-\(n.suffix(4))"
    }
}

private struct LinkedRefund:Decodable,Identifiable {
    let id,status:String
    let amount:Int
}
private struct StripeCharge:Decodable,Identifiable {
    let id,payer,method,intent:String
    let created:Double
    let amount,refunded:Int
    let disputed:Bool
    let refunds:[LinkedRefund]?
    var stamp:String {Date(timeIntervalSince1970:created/1000).rideStamp}
    var searchable:String {[payer,method,id,intent,stamp,rideMoney(amount)].joined(separator:" ")}
    var waiting:Bool {refunds?.contains{["pending","requires_action"].contains($0.status)} ?? false}
}
private struct StripePage:Decodable {let items:[StripeCharge];let next:String?}
struct StripeHistory:View {
    let contact:DriverContact
    var browsing=false
    @EnvironmentObject var store:DispatchStore
    @Environment(\.dismiss) private var dismiss
    @State private var items:[StripeCharge]=[]
    @State private var next:String?
    @State private var filter=""
    @State private var linking:StripeCharge?
    @State private var busy=false
    @State private var issue=""
    private var results:[StripeCharge] {
        if filter.isEmpty {return items}
        return items.filter{$0.searchable.localizedCaseInsensitiveContains(filter)}
    }
    private var heading:some View {
        Section {
            if !browsing {
                NavigationLink("Link a Stripe payment",destination:StripeHistory(contact:contact,browsing:true))
            }
            if busy {ProgressView()}
            if !issue.isEmpty {Text(issue).foregroundStyle(.orange)}
            if !busy && items.isEmpty && issue.isEmpty {
                Text(browsing ? "No unlinked card payments on this page.":"No linked Stripe payments.")
            }
        } header:{Text(contact.name+" · "+contact.phone.usPhone)}
    }
    @ViewBuilder private func paymentRow(_ charge:StripeCharge)->some View {
        if browsing {
            Button{linking=charge} label:{row(charge)}
        } else {
            NavigationLink(destination:LinkedChargeDetail(contact:contact,item:charge)){row(charge)}
        }
    }
    private var payments:some View {
        List {
            heading
            ForEach(results){charge in paymentRow(charge)}
            if let cursor=next {
                Button("Load older payments"){Task{await self.load(cursor)}}
            }
        }
    }
    private func linkAlert(_ charge:StripeCharge)->Alert {
        let summary="\(rideMoney(charge.amount)) · \(charge.method)\n\(charge.stamp)\nNo new charge will be made."
        return Alert(title:Text("Link payment to \(contact.name)?"),message:Text(summary),
                     primaryButton:.default(Text("Link payment")){Task{await self.link(charge)}},secondaryButton:.cancel())
    }
    var body:some View {
        payments.disabled(busy).driverSurface()
            .navigationTitle(browsing ? "Link payment":"Stripe payments")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text:$filter,prompt:"Name, last four, total or date")
            .task{await self.load()}.refreshable{await self.load()}
            .alert(item:$linking,content:linkAlert)
    }
    private func row(_ item:StripeCharge)->some View {
        VStack(alignment:.leading,spacing:4){
            Text(rideMoney(item.amount)+" · "+item.method).font(.headline)
            if !item.payer.isEmpty {Text(item.payer).font(.subheadline)}
            Text(item.stamp).font(.caption)
            if item.refunded>0 {Text("Refunded "+rideMoney(item.refunded)).font(.caption)}
        }
    }
    private func load(_ cursor:String="") async {
        guard !busy else{return}
        busy=true;issue=""
        defer {busy=false}
        do {
            let page=try await store.dispatchRequest(browsing ? "stripeBrowse":"stripeLinked",["phone":contact.number,"after":cursor],as:StripePage.self)
            items=cursor.isEmpty ? page.items : items+page.items
            next=page.next
        } catch {issue=error.localizedDescription}
    }
    private func link(_ item:StripeCharge) async {
        busy=true
        defer {busy=false}
        do {
            _ = try await store.dispatchRequest("stripeLink",["charge":item.id,"phone":contact.number,"amount":item.amount],as:StripeCharge.self)
            dismiss()
        } catch {issue=error.localizedDescription}
    }
}
private struct LinkedChargeDetail:View {
    let contact:DriverContact
    @State var item:StripeCharge
    @EnvironmentObject var store:DispatchStore
    @State private var issue=""
    @State private var amount=""
    @State private var busy=false
    @State private var ready=false
    @State private var confirming=false
    private var cents:Int {
        guard amount.range(of:"^[0-9]{1,6}([.][0-9]{1,2})?$",options:.regularExpression) != nil,let dollars=Double(amount) else{return 0}
        return Int((dollars*100).rounded())
    }
    var body:some View {
        List {
            Section(contact.name) {
                LabeledContent(item.method,value:rideMoney(item.amount))
                Text(item.stamp)
                Text(item.id).font(.caption).textSelection(.enabled)
                if !issue.isEmpty {Text(issue).foregroundStyle(.orange)}
                if busy {ProgressView()}
                Button("Refresh Stripe"){Task{await update()}}
            }
            ForEach(item.refunds ?? []){refund in
                LabeledContent("Refund · "+refund.status,value:rideMoney(refund.amount))
            }
            if ready && item.amount>item.refunded && !item.disputed && !item.waiting {
                Section("Refund to original card"){
                    LabeledContent("Available",value:rideMoney(item.amount-item.refunded))
                    TextField("Refund amount",text:$amount).keyboardType(.decimalPad)
                    Button("Refund "+rideMoney(cents),role:.destructive){confirming=true}
                        .disabled(cents<=0 || cents>item.amount-item.refunded)
                }
            }
        }.disabled(busy).driverSurface().navigationTitle("Stripe payment")
            .task{await update()}
            .alert("Refund "+rideMoney(cents)+" to "+item.method+"?",isPresented:$confirming){
                Button("Refund",role:.destructive){let value=cents;Task{await update(value)}}
                Button("Cancel",role:.cancel){}
            }
    }
    private func update(_ value:Int=0) async {
        guard !busy else{return}
        busy=true;issue="";ready=false
        defer {busy=false}
        do {
            item=try await store.dispatchRequest(value>0 ? "stripeReturn":"stripeRefresh",["phone":contact.number,"charge":item.id,"cents":value,"base":item.refunded],as:StripeCharge.self)
            amount=String(format:"%.2f",Double(item.amount-item.refunded)/100)
            ready=true
        } catch {issue=error.localizedDescription}
    }
}
extension Date {
    var rideStamp:String {
        let f=DateFormatter()
        f.locale=Locale(identifier:"en_US")
        f.timeZone=TimeZone(identifier:"America/Chicago")
        f.dateFormat="MMM d, yyyy 'at' h:mm a"
        return f.string(from:self)
    }
}

private struct CardSession:Decodable {
    let pk:String
    let setup,secret:String?
    let paid:Bool?
}
private struct StoredCard:Identifiable,Decodable {
    let id,brand,last4,exp:String
    var label:String {brand.uppercased()+" •••• "+last4}
}
private struct CardList:Decodable {let cards:[StoredCard]}
private struct WalletOwner:Decodable,Identifiable {let id,name,email,phone:String}
private struct WalletList:Decodable {let accounts:[WalletOwner]}

// Stripe presents and handles all card fields. Only the setup ID returns to the account API.
private struct CardEntry:View {
    @EnvironmentObject var store:DispatchStore
    let account:String?
    let trip:Pickup?
    var contact:DriverContact?=nil
    var saved:()->Void = {}
    @State private var target:String?
    @State private var confirmation=""
    @State private var sheet:PaymentSheet?
    @State private var present=false
    @State private var busy=false
    @State private var retrySetup:String?
    @State private var issue=""
    var body:some View {
        VStack(alignment:.leading) {
            Button {
                Task {await begin()}
            } label:{
                Label(retrySetup != nil ? "Retry saving card" : trip.map{"Charge Card · "+$0.amount} ?? "Add Card",systemImage:"creditcard.fill")
                    .frame(maxWidth:.infinity,minHeight:36)
            }.buttonStyle(.borderedProminent).foregroundStyle(Color.plum).disabled(busy)
            if !confirmation.isEmpty {Label(confirmation,systemImage:"checkmark.circle.fill").font(.subheadline).foregroundStyle(.green)}
            if busy {ProgressView()}
            if !issue.isEmpty {Text(issue).font(.footnote).foregroundStyle(.orange)}
        }.background {
            if let sheet {
                Color.clear.paymentSheet(isPresented:$present,paymentSheet:sheet,onCompletion:finish)
                    .onAppear{present=true}
            }
        }
    }
    @MainActor private func begin() async {
        guard !busy else{return}
        busy=true
        issue=""
        confirmation=""
        if let retrySetup {await save(retrySetup);return}
        do {
            let result:CardSession
            if let contact {
                target=try await resolve(contact)
            } else {target=account}
            if let account=target {
                result=try await store.dispatchRequest("driverAddCard",["account":account],as:CardSession.self)
            } else if let trip {
                result=try await store.dispatchRequest("driverCard",["trip":trip.id,"amount":trip.fare+trip.tip],as:CardSession.self)
                if result.paid==true {await store.call("trips");busy=false;return}
            } else {busy=false;return}
            guard let secret=result.secret,target==nil || result.setup != nil else{throw URLError(.badServerResponse)}
            STPAPIClient.shared.publishableKey=result.pk
            var config=PaymentSheet.Configuration()
            config.merchantDisplayName="ZYPKC"
            if let setup=result.setup {
                setupID=setup
                config.primaryButtonLabel="Save Card"
                sheet=PaymentSheet(setupIntentClientSecret:secret,configuration:config)
            } else {
                sheet=PaymentSheet(paymentIntentClientSecret:secret,configuration:config)
            }
        } catch {
            issue=error.localizedDescription
            if trip != nil {await store.call("trips")}
            busy=false
        }
    }
    @MainActor private func resolve(_ c:DriverContact) async throws -> String {
        if c.id.count==64 {return c.id}
        if !c.id.isEmpty && !c.id.hasPrefix("trip-") {return "contact:"+c.id}
        if c.id.hasPrefix("trip-") {
            let tripID=String(c.id.dropFirst(5))
            if let ride=store.trips.first(where:{$0.id==tripID}),ride.direct != true {
                let owners=try await store.dispatchRequest("rideWallets",["trip":tripID],as:WalletList.self).accounts
                if let exact=owners.first(where:{!$0.id.hasPrefix("contact:")}) {return exact.id}
            }
        }
        guard c.number.count==10 && !c.name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else {
            throw NSError(domain:"ZYPKC",code:1,userInfo:[NSLocalizedDescriptionKey:"Enter a rider name and phone number to save a card."])
        }
        let contacts=try await store.dispatchRequest("contacts",[:],as:ContactList.self).contacts
        if let current=contacts.first(where:{$0.number==c.number}) {
            guard current.name.localizedCaseInsensitiveCompare(c.name) == .orderedSame else {
                throw NSError(domain:"ZYPKC",code:1,userInfo:[NSLocalizedDescriptionKey:"This phone belongs to another contact. Open the correct customer first."])
            }
            return "contact:"+current.id
        }
        let fields:[String:Any]=["name":c.name,"phone":c.number,"email":c.email,"address":c.address,"notes":c.notes]
        let updated=try await store.dispatchRequest("saveContact",fields,as:ContactList.self).contacts
        guard let current=updated.first(where:{$0.number==c.number}) else {throw URLError(.badServerResponse)}
        store.contacts=updated
        await store.call("trips")
        return "contact:"+current.id
    }
    @State private var setupID=""
    @MainActor private func save(_ id:String) async {
        guard let account=target else{busy=false;return}
        do {
            let result = try await store.dispatchRequest("driverSaveCard",["account":account,"setup":id],as:CardList.self)
            retrySetup=nil
            confirmation="Card saved"
            if let last=result.cards.last {confirmation+=" · "+last.label}
            saved()
            if contact != nil {await store.call("contacts")}
        } catch {retrySetup=id;issue=error.localizedDescription}
        busy=false
    }
    @MainActor private func finish(_ result:PaymentSheetResult){
        present=false
        sheet=nil
        Task {
            switch result {
            case .completed:
                if let trip {
                    await store.call("checkPayment",["trip":trip.id])
                    if !store.trips.contains(where:{$0.id==trip.id && $0.paid}) {
                        issue="Payment unconfirmed. Check payment before retrying."
                        await store.call("trips")
                    }
                } else {await save(setupID)}
            case .failed, .canceled:
                if case .failed = result {issue="Card could not be verified. Check the details and try again."}
                if let trip {await store.call("closePayment",["trip":trip.id]);await store.call("trips")}
            }
            busy=false
        }
    }
}
struct AddRiderCard:View {
    let contact:DriverContact
    var saved:()->Void = {}
    var body:some View {
        CardEntry(account:nil,trip:nil,contact:contact,saved:saved)
    }
}
extension Pickup {
    var cardContact:DriverContact { DriverContact(id:"trip-"+id,name:name,phone:phone,email:email) }
}
struct RiderCards:View {
    @EnvironmentObject var store:DispatchStore
    let account:String
    let name:String
    var trip:Pickup?=nil
    @State private var cards:[StoredCard]=[]
    @State private var selected:StoredCard?
    @State private var removing:StoredCard?
    @State private var issue=""
    @State private var busy=false
    @Environment(\.dismiss) private var dismiss
    var body:some View {
        List {
            Section(name){
                CardEntry(account:account,trip:nil){Task{await load()}}
                Text("Stripe saves this card for future rides. Saving alone won’t charge it.").font(.footnote).foregroundStyle(.secondary)
                if busy {ProgressView()}
                if !issue.isEmpty {Text(issue).foregroundStyle(.orange)}
            }
            ForEach(cards){card in
                Section {
                    LabeledContent(card.label,value:"Exp. "+card.exp)
                    if let trip {
                        Button("Charge "+trip.amount){selected=card}.buttonStyle(.borderedProminent).foregroundStyle(Color.plum)
                    } else {
                        Button("Remove from account",role:.destructive){removing=card}
                    }
                }
            }
        }.disabled(busy).driverSurface().navigationTitle("Saved Cards").navigationBarTitleDisplayMode(.inline)
        .task{await load()}
        .alert("Charge "+(trip?.amount ?? "")+"?",isPresented:Binding(get:{selected != nil},set:{if !$0 {selected=nil}}),presenting:selected){card in
            Button("Charge"){Task{await charge(card)}}
            Button("Cancel",role:.cancel){}
        } message:{card in Text(name+" · "+card.label)}
        .alert("Remove card?",isPresented:Binding(get:{removing != nil},set:{if !$0 {removing=nil}}),presenting:removing){card in
            Button("Remove",role:.destructive){Task{await load(card.id)}}
            Button("Cancel",role:.cancel){}
        } message:{card in Text(card.label)}
    }
    private func load(_ remove:String="") async {
        busy=true;issue=""
        defer {busy=false}
        do {
            cards=try await store.dispatchRequest(remove.isEmpty ? "driverCards":"driverRemoveCard",["account":account,"card":remove],as:CardList.self).cards
        } catch {issue=error.localizedDescription}
    }
    private func charge(_ card:StoredCard) async {
        guard let trip,!busy else{return}
        busy=true
        defer {busy=false}
        await store.call("chargeSaved",["trip":trip.id,"amount":trip.fare+trip.tip,"card":card.id,"account":account])
        issue=store.error
        await store.call("trips")
        if store.trips.contains(where:{$0.id==trip.id && ($0.paid || $0.paymentURL != nil)}) {dismiss()}
    }
}
struct RideCardOptions:View {
    @EnvironmentObject var store:DispatchStore
    let trip:Pickup
    @State private var owners:[WalletOwner]=[]
    private func refreshWallets() async {
        do {owners=try await store.dispatchRequest("rideWallets",["trip":trip.id],as:WalletList.self).accounts;issue=""}
        catch {issue=error.localizedDescription}
    }
    @State private var issue=""
    var body:some View {
        if trip.paymentURL==nil {CardEntry(account:nil,trip:trip)}
        AddRiderCard(contact:trip.cardContact){Task{await refreshWallets()}}
            .task(id:trip.id){await refreshWallets()}
        if trip.paymentURL==nil {
            ForEach(owners){owner in
                NavigationLink {
                    RiderCards(account:owner.id,name:owner.name,trip:trip)
                } label:{
                    VStack(alignment:.leading){
                        Text("Charge a saved card")
                        Text(owner.name+" · "+(owner.id.hasPrefix("contact:") ? "Driver contact":owner.email)).font(.caption)
                    }
                }
            }
            if !issue.isEmpty {Text(issue).foregroundStyle(.orange)}
        }
    }
}
