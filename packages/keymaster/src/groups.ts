import { InvalidParameterError } from '@didcid/common/errors';
import type {
    CreateAssetOptions,
    Group,
    GroupData,
} from '@didcid/keymaster/types';
import type Keymaster from './keymaster.js';

export class Groups {
    constructor(private readonly keymaster: Keymaster) { }

    async createGroup(
        name: string,
        options: CreateAssetOptions = {}
    ): Promise<string> {
        const group: GroupData = {
            version: 2,
            members: [],
        };

        return this.keymaster.createAsset({ name, group }, options);
    }

    async getGroup(id: string): Promise<Group | null> {
        const asset = await this.keymaster.resolveAsset(id) as any;
        if (!asset) {
            return null;
        }

        // V2: { name, group: { version: 2, members } }
        if (asset.group?.version === 2) {
            return { name: asset.name, members: asset.group.members };
        }

        // V1: { group: { name, members } }
        if (asset.group?.name && Array.isArray(asset.group?.members)) {
            const group: Group = asset.group;
            await this.keymaster.mergeData(id, { name: group.name, group: { version: 2, members: group.members } });
            return group;
        }

        return null;
    }

    async addGroupMember(
        groupId: string,
        memberId: string
    ): Promise<boolean> {
        const groupDID = await this.keymaster.lookupDID(groupId);
        const memberDID = await this.keymaster.lookupDID(memberId);

        // Can't add a group to itself
        if (memberDID === groupDID) {
            throw new InvalidParameterError("can't add a group to itself");
        }

        try {
            // test for valid member DID
            await this.keymaster.resolveDID(memberDID);
        }
        catch {
            throw new InvalidParameterError('memberId');
        }

        const group = await this.keymaster.getGroup(groupId);

        if (!group?.members) {
            throw new InvalidParameterError('groupId');
        }

        // If already a member, return immediately
        if (group.members.includes(memberDID)) {
            return true;
        }

        // Can't add a mutual membership relation
        const isMember = await this.keymaster.testGroup(memberId, groupId);

        if (isMember) {
            throw new InvalidParameterError("can't create mutual membership");
        }

        const members = new Set(group.members);
        members.add(memberDID);
        const updatedMembers = Array.from(members);

        return this.keymaster.mergeData(groupDID, { group: { version: 2, members: updatedMembers } });
    }

    async removeGroupMember(
        groupId: string,
        memberId: string
    ): Promise<boolean> {
        const groupDID = await this.keymaster.lookupDID(groupId);
        const memberDID = await this.keymaster.lookupDID(memberId);
        const group = await this.keymaster.getGroup(groupDID);

        if (!group?.members) {
            throw new InvalidParameterError('groupId');
        }

        try {
            // test for valid member DID
            await this.keymaster.resolveDID(memberDID);
        }
        catch {
            throw new InvalidParameterError('memberId');
        }

        // If not already a member, return immediately
        if (!group.members.includes(memberDID)) {
            return true;
        }

        const members = new Set(group.members);
        members.delete(memberDID);
        const updatedMembers = Array.from(members);

        return this.keymaster.mergeData(groupDID, { group: { version: 2, members: updatedMembers } });
    }

    async testGroup(
        groupId: string,
        memberId?: string
    ): Promise<boolean> {
        try {
            const group = await this.keymaster.getGroup(groupId);

            if (!group) {
                return false;
            }

            if (!memberId) {
                return true;
            }

            const didMember = await this.keymaster.lookupDID(memberId);
            let isMember = group.members.includes(didMember);

            if (!isMember) {
                for (const did of group.members) {
                    isMember = await this.keymaster.testGroup(did, didMember);

                    if (isMember) {
                        break;
                    }
                }
            }

            return isMember;
        }
        catch (error) {
            return false;
        }
    }

    async listGroups(owner?: string): Promise<string[]> {
        const assets = await this.keymaster.listAssets(owner);
        const groups = [];

        for (const did of assets) {
            const isGroup = await this.keymaster.testGroup(did);

            if (isGroup) {
                groups.push(did);
            }
        }

        return groups;
    }
}
