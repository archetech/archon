# The same through a Keymaster service, from Python. keymaster_sdk is a client
# of the service, configured once for the whole process.
import os

import keymaster_sdk as keymaster

keymaster.connect({
    "url": os.environ["ARCHON_KEYMASTER_URL"],
    "apiKey": os.environ["ARCHON_ADMIN_API_KEY"],
    "waitUntilReady": True,
    "intervalSeconds": 1,
    "maxRetries": 30,
})
print("Registries:", keymaster.list_registries())

# One wallet and one current identity, shared by every caller of the service.
# Putting the old one back is not atomic, so this runs only on a service
# nothing else is using at the time.
before = keymaster.get_current_id()
did = keymaster.create_id("Example app")
print("Created", did)
print("Listed:", "Example app" in keymaster.list_ids())
print("Current identity:", keymaster.get_current_id())

if before:
    keymaster.set_current_id(before)
keymaster.remove_id("Example app")
print("Current identity put back:", keymaster.get_current_id() == before)
