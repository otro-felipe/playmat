package mage.abilities.keyword;

import mage.abilities.MageSingleton;
import mage.abilities.StaticAbility;
import mage.constants.Zone;

import java.io.ObjectStreamException;

/**
 * Star Trek: a permanent with this ability can't be returned to its owner's hand to pay a beam me up cost
 * ({@link BeamMeUpAbility}). Granted by Marooned.
 *
 * @author Thoughtseize
 */
public class CantBeBeamedUpAbility extends StaticAbility implements MageSingleton {

    private static final CantBeBeamedUpAbility instance = new CantBeBeamedUpAbility();

    private Object readResolve() throws ObjectStreamException {
        return instance;
    }

    public static CantBeBeamedUpAbility getInstance() {
        return instance;
    }

    private CantBeBeamedUpAbility() {
        super(Zone.BATTLEFIELD, null);
    }

    @Override
    public String getRule() {
        return "can't be beamed up";
    }

    @Override
    public CantBeBeamedUpAbility copy() {
        return instance;
    }
}
