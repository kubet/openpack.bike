#import "HeartBluetoothFactory.h"

// watchOS 26.2 exposes CBPeripheralManager(), but marks the typed mutable-GATT
// initializers unavailable. Isolate the runtime compatibility boundary here.
// These are the documented CoreBluetooth selectors, not private service UUIDs
// or a relay. Availability at runtime is checked; physical-watch verification
// is still required. No SDK headers or availability macros are modified.
// The ownership annotations match Objective-C init's consumed self/+1 result.
typedef CBMutableService * _Nullable (*ServiceInit)(id __attribute__((ns_consumed)), SEL, CBUUID *, BOOL)
    __attribute__((ns_returns_retained));
typedef CBMutableCharacteristic * _Nullable (*MeasurementInit)(id __attribute__((ns_consumed)), SEL,
    CBUUID *, CBCharacteristicProperties, NSData * _Nullable, CBAttributePermissions)
    __attribute__((ns_returns_retained));

@implementation HeartBluetoothFactory
+ (CBMutableService *)serviceWithUUID:(CBUUID *)uuid measurementUUID:(CBUUID *)measurementUUID error:(NSError **)error {
    NSString *failure = @"Bluetooth heart-rate services are unavailable on this watch.";
    @try {
        SEL serviceSelector = NSSelectorFromString(@"initWithType:primary:");
        SEL measurementSelector = NSSelectorFromString(@"initWithType:properties:value:permissions:");
        if ([CBMutableService instancesRespondToSelector:serviceSelector] &&
            [CBMutableCharacteristic instancesRespondToSelector:measurementSelector]) {
            ServiceInit makeService = (ServiceInit)[CBMutableService instanceMethodForSelector:serviceSelector];
            MeasurementInit makeMeasurement = (MeasurementInit)[CBMutableCharacteristic instanceMethodForSelector:measurementSelector];
            CBMutableService *service = makeService([CBMutableService alloc], serviceSelector, uuid, YES);
            CBMutableCharacteristic *measurement = makeMeasurement([CBMutableCharacteristic alloc], measurementSelector,
                measurementUUID, CBCharacteristicPropertyNotify, nil, 0);
            if (service && measurement) {
                service.characteristics = @[measurement];
                return service;
            }
        }
    } @catch (NSException *exception) {
        failure = [NSString stringWithFormat:@"Bluetooth service creation failed: %@", exception.reason ?: exception.name];
    }
    if (error) *error = [NSError errorWithDomain:@"dev.openpack.watchhr.bluetooth" code:1
        userInfo:@{NSLocalizedDescriptionKey: failure}];
    return nil;
}
@end
