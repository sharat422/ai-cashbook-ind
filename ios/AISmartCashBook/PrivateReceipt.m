#import <React/RCTBridgeModule.h>
#import <Foundation/Foundation.h>

@interface PrivateReceipt : NSObject <RCTBridgeModule, NSURLSessionTaskDelegate>
@end

@implementation PrivateReceipt
RCT_EXPORT_MODULE()
+ (BOOL)requiresMainQueueSetup { return NO; }

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response
    newRequest:(NSURLRequest *)request
    completionHandler:(void (^)(NSURLRequest *))completionHandler {
  completionHandler(nil);
}

RCT_EXPORT_METHOD(read:(NSString *)origin name:(NSString *)name token:(NSString *)token
                  business:(NSString *)business resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject) {
  if (![[NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"https://[A-Za-z0-9.-]+(:[0-9]+)?"] evaluateWithObject:origin] ||
      ![[NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"[a-f0-9]{32}[.](jpg|jpeg|png|webp|pdf|heic)"] evaluateWithObject:name]) {
    reject(@"receipt", @"Invalid attachment", nil);
    return;
  }
  NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/uploads/%@", origin, name]];
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
  [request setValue:[@"Bearer " stringByAppendingString:token] forHTTPHeaderField:@"Authorization"];
  [request setValue:business forHTTPHeaderField:@"X-Business-Id"];
  NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
  config.URLCache = nil;
  config.HTTPShouldSetCookies = NO;
  config.timeoutIntervalForResource = 45;
  NSURLSession *session = [NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:nil];
  [[session dataTaskWithRequest:request completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
    NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
    if (error || data.length > 10485760) {
      reject(@"receipt", @"Attachment unavailable", error);
      return;
    }
    BOOL revoked = [[http valueForHTTPHeaderField:@"X-Bolcash-Access"] isEqual:@"revoked"];
    resolve(@{@"status": @(http.statusCode), @"revoked": @(revoked),
              @"data": http.statusCode == 200 ? [data base64EncodedStringWithOptions:0] : @""});
  }] resume];
  [session finishTasksAndInvalidate];
}
@end
