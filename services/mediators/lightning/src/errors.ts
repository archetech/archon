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
