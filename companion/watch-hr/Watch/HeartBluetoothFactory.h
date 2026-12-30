#import <Foundation/Foundation.h>
#import <CoreBluetooth/CoreBluetooth.h>

NS_ASSUME_NONNULL_BEGIN

@interface HeartBluetoothFactory : NSObject
+ (nullable CBMutableService *)serviceWithUUID:(CBUUID *)uuid
                             measurementUUID:(CBUUID *)measurementUUID
                                       error:(NSError **)error
    NS_SWIFT_NAME(makeService(uuid:measurementUUID:));
@end

NS_ASSUME_NONNULL_END
