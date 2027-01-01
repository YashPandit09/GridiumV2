pragma circom 2.2.2;

template Unsigned(n) {
    signal input value;
    signal bits[n];
    var sum = 0;
    for (var i = 0; i < n; i++) {
        bits[i] <-- (value >> i) & 1;
        bits[i] * (bits[i] - 1) === 0;
        sum += bits[i] * (1 << i);
    }
    value === sum;
}

template EnergyProof() {
    signal input total_solar;
    signal input total_load;
    signal input allocation;
    signal output surplus;
    surplus <== total_solar - total_load;
    component solar = Unsigned(16);
    component load = Unsigned(16);
    component amount = Unsigned(16);
    component record = Unsigned(64);
    solar.value <== total_solar;
    load.value <== total_load;
    amount.value <== surplus;
    record.value <== allocation;
}

component main {public [allocation]} = EnergyProof();
