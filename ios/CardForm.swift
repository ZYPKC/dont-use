import SwiftUI
import StripePayments

// Keep card fields local to this screen. Only Stripe's SDK receives the entered values.
struct CardForm:UIViewControllerRepresentable {
    let secret:String
    let rider:String
    let amount:String?
    let finish:(STPPaymentHandlerActionStatus)->Void

    func makeUIViewController(context:Context)->CardController {
        let controller=CardController()
        controller.form=self
        return controller
    }
    func updateUIViewController(_ uiViewController:CardController,context:Context){}
}

final class CardController:UIViewController,STPAuthenticationContext {
    var form:CardForm!
    private let number=UITextField(),expiry=UITextField(),code=UITextField(),zip=UITextField()
    private let warning=UILabel(),submit=UIButton(type:.system),cancel=UIButton(type:.system)
    private let gold=UIColor(red:1,green:0.84,blue:0.43,alpha:1)
    private let ink=UIColor(red:0.075,green:0.06,blue:0.1,alpha:1)
    private var working=false
    private var fields:[UITextField]{[number,expiry,code,zip]}
    func authenticationPresentingViewController()->UIViewController {self}

    override func viewDidLoad(){
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor=ink
        view.tintColor=gold
        let scroll=UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints=false
        scroll.keyboardDismissMode = .interactive
        view.addSubview(scroll)
        let stack=UIStackView()
        stack.translatesAutoresizingMaskIntoConstraints=false
        stack.axis = .vertical
        stack.spacing=16
        scroll.addSubview(stack)
        let guide=scroll.contentLayoutGuide
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo:view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo:view.trailingAnchor),
            scroll.topAnchor.constraint(equalTo:view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo:view.keyboardLayoutGuide.topAnchor),
            stack.topAnchor.constraint(equalTo:guide.topAnchor,constant:22),
            stack.bottomAnchor.constraint(equalTo:guide.bottomAnchor,constant:-24),
            stack.leadingAnchor.constraint(equalTo:guide.leadingAnchor,constant:22),
            stack.trailingAnchor.constraint(equalTo:guide.trailingAnchor,constant:-22),
            stack.widthAnchor.constraint(equalTo:scroll.frameLayoutGuide.widthAnchor,constant:-44)
        ])
        func label(_ text:String,_ size:CGFloat,_ weight:UIFont.Weight,_ color:UIColor)->UILabel {
            let l=UILabel()
            l.text=text;l.numberOfLines=0;l.textColor=color
            l.font = .systemFont(ofSize:size,weight:weight)
            return l
        }
        cancel.setTitle("Cancel",for:.normal)
        cancel.addTarget(self,action:#selector(closeForm),for:.touchUpInside)
        let header=UIStackView(arrangedSubviews:[label("ZYPKC",21,.black,gold),UIView(),cancel])
        header.heightAnchor.constraint(greaterThanOrEqualToConstant:44).isActive=true
        stack.addArrangedSubview(header)
        let title=form.amount==nil ? "Add Card":"Charge Card"
        stack.addArrangedSubview(label(title,31,.bold,.white))
        stack.addArrangedSubview(label(form.rider,18,.semibold,gold))
        func field(_ field:UITextField,_ title:String,_ hint:String)->UIStackView {
            field.placeholder=hint
            field.accessibilityLabel=title
            field.keyboardType = .numberPad
            field.autocorrectionType = .no
            field.spellCheckingType = .no
            field.font = .monospacedDigitSystemFont(ofSize:18,weight:.medium)
            field.adjustsFontSizeToFitWidth=true
            field.minimumFontSize=13
            field.textColor = .white
            field.backgroundColor=UIColor(white:1,alpha:0.085)
            field.layer.cornerRadius=13
            field.layer.borderWidth=1
            field.layer.borderColor=UIColor(white:1,alpha:0.17).cgColor
            field.leftView=UIView(frame:CGRect(x:0,y:0,width:14,height:1))
            field.leftViewMode = .always
            field.heightAnchor.constraint(equalToConstant:54).isActive=true
            field.addTarget(self,action:#selector(changed(_:)),for:.editingChanged)
            let bar=UIToolbar()
            bar.items=[UIBarButtonItem(barButtonSystemItem:.flexibleSpace,target:nil,action:nil),
                       UIBarButtonItem(title:field===zip ? "Done":"Next",style:.done,target:self,action:#selector(advance))]
            bar.sizeToFit()
            field.inputAccessoryView=bar
            let pair=UIStackView(arrangedSubviews:[label(title,14,.semibold,.secondaryLabel),field])
            pair.axis = .vertical;pair.spacing=7
            return pair
        }
        number.textContentType = .creditCardNumber
        code.isSecureTextEntry=true
        zip.textContentType = .postalCode
        stack.addArrangedSubview(field(number,"Card number","0000 0000 0000 0000"))
        let pair=UIStackView(arrangedSubviews:[field(expiry,"Expiration","MM/YY"),field(code,"CVC","123")])
        pair.distribution = .fillEqually;pair.spacing=14
        stack.addArrangedSubview(pair)
        stack.addArrangedSubview(field(zip,"Billing ZIP","00000"))
        warning.numberOfLines=0;warning.textColor = .systemOrange;warning.isHidden=true
        stack.addArrangedSubview(warning)
        submit.setTitle(form.amount.map{"Charge "+$0} ?? "Save Card",for:.normal)
        submit.titleLabel?.font = .systemFont(ofSize:18,weight:.bold)
        submit.backgroundColor=gold;submit.setTitleColor(ink,for:.normal)
        submit.layer.cornerRadius=15
        submit.heightAnchor.constraint(equalToConstant:56).isActive=true
        submit.addTarget(self,action:#selector(confirm),for:.touchUpInside)
        stack.addArrangedSubview(submit)
        stack.addArrangedSubview(label(form.amount==nil ? "Saves this card for future rides. No charge today.":"One-time payment for this ride.",14,.regular,.secondaryLabel))
        NotificationCenter.default.addObserver(self,selector:#selector(hideFields),name:UIApplication.willResignActiveNotification,object:nil)
        NotificationCenter.default.addObserver(self,selector:#selector(showFields),name:UIApplication.didBecomeActiveNotification,object:nil)
    }
    @objc private func hideFields(){fields.forEach{$0.alpha=0}}
    @objc private func showFields(){fields.forEach{$0.alpha=1}}
    @objc private func advance(){
        if let i=fields.firstIndex(where:{$0.isFirstResponder}),i<3 {fields[i+1].becomeFirstResponder()}
        else {view.endEditing(true)}
    }
    private func digits(_ f:UITextField)->String {
        (f.text ?? "").filter{$0.isASCII && $0.isNumber}
    }
    @objc private func changed(_ f:UITextField){
        warning.isHidden=true
        let value=digits(f)
        if f===number {
            var text=""
            let amex=value.hasPrefix("34") || value.hasPrefix("37")
            let breaks=amex ? [4,10]:[4,8,12,16]
            for (i,ch) in value.prefix(19).enumerated(){
                if breaks.contains(i){text+=" "}
                text.append(ch)
            }
            f.text=text
        } else if f===expiry {
            f.text=String(value.prefix(2))+(value.count>2 ? "/"+String(value.dropFirst(2).prefix(2)):"")
        } else if f===zip {f.text=String(value.prefix(5))}
        else if value.count>4 {f.text=String(value.prefix(4))}
    }
    private func invalid(_ field:UITextField,_ message:String) {
        warning.text=message;warning.isHidden=false;field.becomeFirstResponder()
        UIAccessibility.post(notification:.announcement,argument:message)
    }
    @objc private func closeForm(){if !working {complete(.canceled)}}
    private func complete(_ status:STPPaymentHandlerActionStatus){
        fields.forEach{$0.text=nil}
        form.finish(status)
    }
    @objc private func confirm(){
        guard !working else{return}
        let pan=digits(number),date=digits(expiry),cvc=digits(code),postal=digits(zip)
        let month=String(date.prefix(2)),year=String(date.suffix(2))
        guard STPCardValidator.validationState(forNumber:pan,validatingCardBrand:true) == .valid else{return invalid(number,"Check the card number.")}
        guard date.count==4,let mm=Int(month),let yy=Int(year),
              STPCardValidator.validationState(forExpirationMonth:month) == .valid,
              STPCardValidator.validationState(forExpirationYear:year,inMonth:month) == .valid else{return invalid(expiry,"Check the expiration date.")}
        guard STPCardValidator.validationState(forCVC:cvc,cardBrand:STPCardValidator.brand(forNumber:pan)) == .valid else{return invalid(code,"Check the security code.")}
        guard postal.count==5 else{return invalid(zip,"Enter the five-digit billing ZIP.")}
        working=true
        view.endEditing(true)
        fields.forEach{$0.isEnabled=false;$0.text=nil}
        submit.isEnabled=false;cancel.isEnabled=false
        submit.setTitle("Processing…",for:.disabled)
        let card=STPPaymentMethodCardParams()
        card.number=pan;card.expMonth=NSNumber(value:mm);card.expYear=NSNumber(value:2000+yy);card.cvc=cvc
        let address=STPPaymentMethodAddress()
        address.postalCode=postal;address.country="US"
        let billing=STPPaymentMethodBillingDetails()
        billing.address=address
        let method=STPPaymentMethodParams(card:card,billingDetails:billing,metadata:nil)
        if form.amount==nil {
            let params=STPSetupIntentConfirmParams(clientSecret:form.secret)
            params.paymentMethodParams=method
            STPPaymentHandler.sharedHandler.confirmSetupIntent(params:params,authenticationContext:self){ [weak self] status,_,_ in
                self?.complete(status)
            }
        } else {
            let params=STPPaymentIntentConfirmParams(clientSecret:form.secret)
            params.paymentMethodParams=method
            STPPaymentHandler.sharedHandler.confirmPaymentIntent(params:params,authenticationContext:self){ [weak self] status,_,_ in
                self?.complete(status)
            }
        }
    }
}
