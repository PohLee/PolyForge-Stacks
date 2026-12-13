// Appendix B identifiers are registered here; enforcement belongs to each work package.
export const INVARIANTS = Object.freeze([
  ...['RTE-01','RTE-02','RTE-03','RTE-04','IDN-01','IDN-02','IDN-03',
    'AUT-01','AUT-02','AUT-03','AUT-04','ADV-01','CTX-01','CTX-02','CTX-03','CTX-04',
    'TEN-01','TEN-02','TEN-03','MET-01','MET-02','MET-03','MET-04','MET-05','MET-06','MET-07','NOB-01'].map(id => `INV-${id}`)
]);
