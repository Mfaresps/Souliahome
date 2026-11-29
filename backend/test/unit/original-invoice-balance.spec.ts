import { bostaDropOffHint, originalInvoiceBalance } from '../../src/shared/original-invoice-balance.util';

describe('originalInvoiceBalance — who owes the exchange\'s original remaining', () => {
  it('Bosta delivered, settlement pending (#3229): the 890 is the carrier\'s, not the customer\'s', () => {
    expect(originalInvoiceBalance({ remaining: 890, deliverySource: 'BOSTA', bostaStatus: 'DELIVERED', carrierSettlement: { status: 'pending', carrierCod: 890 } }))
      .toEqual({ customerRemaining: 0, carrierHeld: 890 });
  });
  it('delivered status alone counts as collected by the carrier', () => {
    expect(originalInvoiceBalance({ remaining: 300, bostaStatus: 'DELIVERED' })).toEqual({ customerRemaining: 0, carrierHeld: 300 });
  });
  it('manual delivery with money left: the customer still owes it', () => {
    expect(originalInvoiceBalance({ remaining: 300, deliverySource: 'MANUAL', bostaStatus: 'DELIVERED' })).toEqual({ customerRemaining: 300, carrierHeld: 0 });
  });
  it('not delivered by a carrier: the customer owes it', () => {
    expect(originalInvoiceBalance({ remaining: 450 })).toEqual({ customerRemaining: 450, carrierHeld: 0 });
  });
  it('settled invoice: nothing open', () => {
    expect(originalInvoiceBalance({ remaining: 0, deliverySource: 'BOSTA' })).toEqual({ customerRemaining: 0, carrierHeld: 0 });
  });
});

describe('bostaDropOffHint — district of the original delivery', () => {
  it('returns Bosta city + district ids and names', () => {
    expect(bostaDropOffHint({ city: { _id: 'C1', name: 'Alexandria' }, district: { _id: 'D1', name: 'Camp Shizar', nameAr: 'كامب شيزار' } }))
      .toEqual({ cityId: 'C1', districtId: 'D1', districtName: 'Camp Shizar', districtNameAr: 'كامب شيزار' });
  });
  it('city only (#3229) or nothing', () => {
    expect(bostaDropOffHint({ city: { _id: 'C1' } })).toEqual({ cityId: 'C1' });
    expect(bostaDropOffHint(undefined)).toEqual({});
  });
});
