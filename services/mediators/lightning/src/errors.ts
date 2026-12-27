export class LightningMediatorError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LightningMediatorError';
    }
}

export class LightningUnavailableError extends LightningMediatorError {
    constructor(detail?: string) {
        super(detail ? `Lightning service unavailable: ${detail}` : 'Lightning service unavailable');
        this.name = 'LightningUnavailableError';
    }
}

// LNbits holds no payment with that hash for the wallet asked. It extends
// LightningUnavailableError so that a route which does not tell it apart
// answers 502, as for any other LNbits failure.
export class PaymentNotFoundError extends LightningUnavailableError {
    constructor(detail?: string) {
        super(detail);
        this.name = 'PaymentNotFoundError';
    }
}

export class LightningPaymentError extends LightningMediatorError {
    constructor(detail?: string) {
        super(detail || 'Lightning payment failed');
        this.name = 'LightningPaymentError';
    }
}

// The recipient's invoice endpoint could not give an invoice. `status` is the
// HTTP status the route answers with: 4xx where the endpoint the recipient
// published cannot be used, 5xx where it answered wrongly or not at all.
export class InvoiceRefusedError extends LightningMediatorError {
    constructor(readonly status: number, message: string) {
        super(message);
        this.name = 'InvoiceRefusedError';
    }
}
