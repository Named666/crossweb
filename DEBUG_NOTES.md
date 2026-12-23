# Plugin Timeout Debugging Guide

## Status
- ✅ ID routing fixed - `keystore.load` works
- ❌ `keystore.generate` times out  
- ❌ `keystore.encrypt` times out (expected - needs biometric setup)
- ❌ `nostr` commands timeout

## For keystore.encrypt timeout
This is expected behavior on an emulator - it's waiting for biometric authentication.

**Fix:** Set up device credential (PIN/password) on the emulator:
```bash
adb shell settings put secure lock_pattern_autolock true
```

Or disable auth requirement for testing by modifying `KeystoreManager.kt` to skip authentication in debug mode.

## For keystore.generate timeout
This should be instant. Possible issues:

1. **Check if method is actually being called:**
   - The C code now includes better error messages
   - Build and run again to see if you get "Generate method is NULL" or "Key generation failed with Java exception"

2. **Verify KeystoreManager is in the classpath:**
   - Make sure `src/plugins/keystore/android/KeystoreManager.kt` is being compiled
   - Check Android Studio's build output

3. **Check for Java exceptions:**
   - Add logging to KeystoreManager.kt generate() method:
   ```kotlin
   @JvmStatic
   fun generate(): String {
       android.util.Log.d("Keystore", "generate() called")
       try {
           val candidate = ByteArray(32)
           do {
               secureRandom.nextBytes(candidate)
           } while (java.math.BigInteger(1, candidate) == java.math.BigInteger.ZERO ||
               java.math.BigInteger(1, candidate) >= secp256k1Order)
           android.util.Log.d("Keystore", "generate() returning")
           return candidate.joinToString("") { "%02x".format(it) }
       } catch (e: Exception) {
           android.util.Log.e("Keystore", "generate() threw exception", e)
           throw e
       }
   }
   ```

4. **Run adb logcat to see what's happening:**
   ```bash
   adb logcat | grep -E "Keystore|Crossweb|IPC"
   ```

## For nostr timeout
The nostr plugin just returns an error message immediately. Should not timeout.

**Check:**
- Is the plugin being registered correctly?
- Is plug_invoke() correctly routing to the nostr plugin?
- Add logging to nostr_invoke() in the C code

## Next Steps
1. Rebuild with the updated keystore plugin code (adds better error messages)
2. Run the app and check the errors shown
3. Check `adb logcat` for any Java exceptions or warnings
4. If you see "Generate method is NULL", the method lookup is failing
5. If you see "Key generation failed with Java exception", the Java code is throwing an exception
