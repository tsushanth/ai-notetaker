package com.kreativekoala.scribeai.utils

import com.kreativekoala.scribeai.data.models.Note
import com.kreativekoala.scribeai.ui.screens.offersDriveExport
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DriveExportTest {
    private fun note(id: String, sourceType: String) =
        Note(id = id, userId = "u", title = "t", content = "", sourceType = sourceType, createdAt = "", updatedAt = "")

    @Test fun onlyAnExplicitTrueCounts() {
        assertTrue(IntegrationHelper.parseDriveAvailable("""{"success":true,"data":[],"available":{"google_drive":true}}"""))
        for (body in listOf(null, "", "<html>", "[]", "{}", """{"success":true,"data":[]}""", """{"available":null}""", """{"available":true}""",
            """{"available":{}}""", """{"available":{"google_drive":false}}""", """{"available":{"google_drive":null}}""",
            """{"available":{"google_drive":"true"}}""", """{"available":{"google_drive":1}}""", """{"data":{"available":{"google_drive":true}}}""")) {
            assertFalse("$body", IntegrationHelper.parseDriveAvailable(body))
        }
    }

    @Test fun offeredOnlyWhenAvailableAndNeverOnTheWelcomeNote() {
        val own = note("a", "youtube")
        assertTrue(offersDriveExport(true, own))
        assertFalse(offersDriveExport(false, own))
        assertFalse(offersDriveExport(true, note(TutorialContent.TUTORIAL_ID, "tutorial")))
        assertFalse(offersDriveExport(true, note("server-copy", "tutorial")))
    }
}
