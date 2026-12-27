// Adapted from Alvin-AIChip/AutoGemini v0.4.14 under MIT. See LICENSE.
import Foundation

struct CardSample: Codable, Hashable {
    enum Controls: String, Codable {
        case allowCancel, allowReject, allowOnce, continueStop, missing, ambiguous, unreadable
    }

    let controls: Controls
    let headingPresent: Bool?
    let textFields: Int?
    let detailsLabelPresent: Bool?
    let networkNoticePresent: Bool?
    let category: PermissionCategory?
    let evidence: PermissionCard.Evidence
    let parameters: PermissionCard.Parameters
    let providerLabelRecognized: Bool

    init(controls: Controls, heading: Bool? = nil, textFields: Int? = nil, details: Bool? = nil,
         networkNotice: Bool? = nil, permission: PermissionCard? = nil) {
        self.controls = controls
        headingPresent = heading
        self.textFields = textFields.map { min($0, 32) }
        detailsLabelPresent = details
        networkNoticePresent = networkNotice
        category = permission?.category
        evidence = permission?.evidence ?? .unresolved
        parameters = permission?.parameters ?? .unavailable
        providerLabelRecognized = permission?.provider != nil
    }
}
