// Offline sensitivity analysis. Published rates are not account invoices; stress reserves are assumptions, not tax advice or approved customer prices.
function integer(x){if(!Number.isSafeInteger(x)||x<0)throw new TypeError("nonnegative safe integer required");return BigInt(x)}

function ceil(a,b){return (a+b-1n)/b}

export function scenario({basicCount,proCount,freeCount,basicPriceMicro=1990000,proPriceMicro=6990000,basicBudgetMicro=500000,proBudgetMicro=2000000,providerMultiplierBps,feeBps,reserveBps,taxStressBps,basicOpsMicro,proOpsMicro,freeBudgetMicro,fixedMicro}){const b=integer(basicCount),p=integer(proCount),f=integer(freeCount);const gross=b*integer(basicPriceMicro)+p*integer(proPriceMicro);const budget=b*integer(basicBudgetMicro)+p*integer(proBudgetMicro);const provider=ceil(budget*integer(providerMultiplierBps),10000n);const fee=ceil(gross*integer(feeBps),10000n),reserve=ceil(gross*integer(reserveBps),10000n),tax=ceil(gross*integer(taxStressBps),10000n);const ops=b*integer(basicOpsMicro)+p*integer(proOpsMicro),free=f*integer(freeBudgetMicro),fixed=integer(fixedMicro);const remainder=gross-provider-fee-reserve-tax-ops-free-fixed;return Object.fromEntries(Object.entries({gross,budget,provider,fee,reserve,tax,ops,free,fixed,remainder}).map(([k,v])=>[k,String(v)]))}

export function tokenCost({input,output,inputRateMicroPerMillion,outputRateMicroPerMillion}){return String(ceil(integer(input)*integer(inputRateMicroPerMillion)+integer(output)*integer(outputRateMicroPerMillion),1000000n))}
export const PROFILES={
  "normal": {
    "providerMultiplierBps": 10000,
    "feeBps": 300,
    "reserveBps": 500,
    "taxStressBps": 0,
    "basicOpsMicro": 250000,
    "proOpsMicro": 600000,
    "freeBudgetMicro": 50000,
    "fixedMicro": 25000000
  },
  "stress": {
    "providerMultiplierBps": 12500,
    "feeBps": 500,
    "reserveBps": 1000,
    "taxStressBps": 1200,
    "basicOpsMicro": 500000,
    "proOpsMicro": 1200000,
    "freeBudgetMicro": 100000,
    "fixedMicro": 50000000
  },
  "extreme": {
    "providerMultiplierBps": 20000,
    "feeBps": 500,
    "reserveBps": 1000,
    "taxStressBps": 1200,
    "basicOpsMicro": 500000,
    "proOpsMicro": 1200000,
    "freeBudgetMicro": 100000,
    "fixedMicro": 50000000
  }
};
export const RATES={
  "llama": [
    293000,
    2253000
  ],
  "luna": [
    50000,
    250000
  ],
  "sol": [
    1000000,
    5000000
  ],
  "miniConservative": [
    1500000,
    9000000
  ]
};
